use std::sync::Arc;

use axum::Json;
use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode};
use oore_contract::{
    ApiError, BuildDetailResponse, BuildStatus, ClaimJobRequest, ClaimJobResponse, ClaimedJob,
    JobStatusResponse, ListRunnersResponse, MAX_RUNNER_CONCURRENT_BUILDS, RUNNER_PROTOCOL_VERSION,
    RegisterRunnerRequest, RegisterRunnerResponse, ReportBuildIdentityRequest, Runner,
    RunnerDiskPressure, RunnerHeartbeatRequest, RunnerHeartbeatResponse, RunnerMetrics,
    RunnerStatus, RunnerToolchainCheck, UpdateJobStatusRequest, UpdateRunnerRequest,
    UpdateRunnerResponse, effective_runner_labels, normalize_runner_labels, runner_disk_pressure,
};
use serde::Deserialize;
use sqlx::{QueryBuilder, Row, Sqlite};
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::builds::{
    RunnerResults, fetch_build_events, transition_build, transition_build_with_results,
};
use crate::extractors::AuthUser;
use crate::incidents::{self, IncidentInput};
use crate::rbac::check_permission;
use crate::store::write_audit_log;
use crate::token::{generate_token, hash_token};
use crate::util::{api_err, extract_bearer, now_unix};

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

/// Resolve the pipeline for a currently assigned job. Signing bundles are
/// available only while the build is assigned or running; requeue and terminal
/// transitions revoke `runner_id` atomically in the build state machine.
pub(crate) async fn require_active_job_signing_grant(
    pool: &sqlx::SqlitePool,
    job_id: &str,
    runner_id: &str,
    headers: &HeaderMap,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    let row = sqlx::query(
        "SELECT pipeline_id, status, runner_id, signing_token_hash FROM builds WHERE id = ?1",
    )
    .bind(job_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, job_id = %job_id, "failed to load active runner assignment");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to authorize runner job",
        )
    })?
    .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;

    let status: String = row.get("status");
    if !matches!(status.as_str(), "assigned" | "running") {
        return Err(api_err(
            StatusCode::CONFLICT,
            "job_not_active",
            "Signing material is available only while the job is active",
        ));
    }

    let assigned_runner: Option<String> = row.get("runner_id");
    if assigned_runner.as_deref() != Some(runner_id) {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "This build is not assigned to your runner",
        ));
    }

    let supplied_token = headers
        .get("x-oore-signing-token")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            api_err(
                StatusCode::UNAUTHORIZED,
                "signing_grant_required",
                "A job-scoped signing grant is required",
            )
        })?;
    let expected_hash: Option<String> = row.get("signing_token_hash");
    let supplied_hash = hash_token(supplied_token);
    if expected_hash.as_deref() != Some(supplied_hash.as_str()) {
        return Err(api_err(
            StatusCode::UNAUTHORIZED,
            "invalid_signing_grant",
            "The job-scoped signing grant is invalid or expired",
        ));
    }

    Ok(row.get("pipeline_id"))
}

// ── RunnerAuth extractor ────────────────────────────────────────

/// Authenticated runner identity extracted from Bearer token.
pub struct RunnerAuth {
    pub runner_id: String,
    pub runner_name: String,
}

impl FromRequestParts<Arc<AppState>> for RunnerAuth {
    type Rejection = (StatusCode, Json<ApiError>);

    fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> impl std::future::Future<Output = Result<Self, Self::Rejection>> + Send {
        let state = state.clone();
        let headers = parts.headers.clone();

        async move {
            let token = extract_bearer(&headers).ok_or_else(|| {
                api_err(
                    StatusCode::UNAUTHORIZED,
                    "missing_auth",
                    "Authorization header required",
                )
            })?;

            let token_hash = hash_token(token);

            let pool = &state.db;

            let row = sqlx::query("SELECT id, name FROM runners WHERE token_hash = ?1")
                .bind(&token_hash)
                .fetch_optional(pool)
                .await
                .map_err(|e| {
                    error!(error = %e, "failed to look up runner by token");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "store_error",
                        "Failed to authenticate runner",
                    )
                })?
                .ok_or_else(|| {
                    api_err(
                        StatusCode::UNAUTHORIZED,
                        "invalid_token",
                        "Invalid runner token",
                    )
                })?;

            Ok(RunnerAuth {
                runner_id: row.get("id"),
                runner_name: row.get("name"),
            })
        }
    }
}

// ── Row conversion ──────────────────────────────────────────────

fn json_labels(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

/// The build tool checks a runner reported under `toolchain`.
fn runner_toolchain(capabilities: &serde_json::Value) -> Vec<RunnerToolchainCheck> {
    capabilities
        .get("toolchain")
        .and_then(|value| serde_json::from_value(value.clone()).ok())
        .unwrap_or_default()
}

fn row_to_runner(row: &sqlx::sqlite::SqliteRow) -> Runner {
    let caps_str: String = row.get("capabilities");
    let capabilities: serde_json::Value = serde_json::from_str(&caps_str).unwrap_or_default();
    let metrics: Option<RunnerMetrics> = row
        .get::<Option<String>, _>("metrics")
        .and_then(|raw| serde_json::from_str(&raw).ok());

    let toolchain = runner_toolchain(&capabilities);
    Runner {
        id: row.get("id"),
        name: row.get("name"),
        status: row.get("status"),
        capabilities,
        labels: json_labels(&row.get::<String, _>("labels")),
        custom_labels: json_labels(&row.get::<String, _>("custom_labels")),
        disk_pressure: metrics
            .as_ref()
            .and_then(|metrics| runner_disk_pressure(metrics.disk_free_bytes)),
        metrics,
        last_heartbeat_at: row.get("last_heartbeat_at"),
        registered_by: row.get("registered_by"),
        cache_purge_requested_at: row.get("cache_purge_requested_at"),
        max_concurrent_builds: row
            .get::<i64, _>("max_concurrent_builds")
            .clamp(1, i64::from(MAX_RUNNER_CONCURRENT_BUILDS))
            as u32,
        toolchain,
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

// ── Handlers ────────────────────────────────────────────────────

/// `POST /v1/runners/register` — register a new runner (admin/owner only).
pub async fn register_runner(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<RegisterRunnerRequest>,
) -> ApiResult<RegisterRunnerResponse> {
    check_permission(&state.enforcer, &auth.0.role, "runners", "write").await?;

    // Validate name
    let name = req.name.trim();
    if name.is_empty() || name.len() > 255 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_name",
            "Runner name must be between 1 and 255 characters",
        ));
    }

    let custom_labels = normalize_runner_labels(&req.labels)
        .map_err(|error| api_err(StatusCode::BAD_REQUEST, "invalid_labels", error))?;
    let labels = effective_runner_labels(&req.capabilities, &custom_labels);

    let token = generate_token();
    let token_hash = hash_token(&token);
    let runner_id = Uuid::new_v4().to_string();
    let now = now_unix();
    let caps_str = serde_json::to_string(&req.capabilities).unwrap_or_else(|_| "{}".to_string());

    let pool = &state.db;

    sqlx::query(
        "INSERT INTO runners (id, name, token_hash, status, capabilities, custom_labels, labels, registered_by, created_at, updated_at) \
         VALUES (?1, ?2, ?3, 'offline', ?4, ?5, ?6, ?7, ?8, ?8)",
    )
    .bind(&runner_id)
    .bind(name)
    .bind(&token_hash)
    .bind(&caps_str)
    .bind(serde_json::to_string(&custom_labels).unwrap_or_else(|_| "[]".to_string()))
    .bind(serde_json::to_string(&labels).unwrap_or_else(|_| "[]".to_string()))
    .bind(&auth.0.user_id)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to insert runner");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to register runner")
    })?;

    let details = serde_json::json!({
        "runner_id": runner_id,
        "runner_name": name,
        "registered_by": auth.0.email,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "runner_registered",
        "runner",
        Some(&runner_id),
        Some(&details),
    )
    .await;

    info!(runner_id = %runner_id, name = %name, registered_by = %auth.0.email, "runner registered");

    let runner = Runner {
        id: runner_id,
        name: name.to_string(),
        status: "offline".to_string(),
        toolchain: runner_toolchain(&req.capabilities),
        capabilities: req.capabilities,
        labels,
        custom_labels,
        metrics: None,
        disk_pressure: None,
        last_heartbeat_at: None,
        registered_by: Some(auth.0.user_id),
        cache_purge_requested_at: None,
        max_concurrent_builds: 1,
        created_at: now,
        updated_at: now,
    };

    Ok(Json(RegisterRunnerResponse { runner, token }))
}

/// `POST /v1/runners/{runner_id}/heartbeat` — runner reports status.
pub async fn runner_heartbeat(
    State(state): State<Arc<AppState>>,
    Path(runner_id): Path<String>,
    runner_auth: RunnerAuth,
    Json(req): Json<RunnerHeartbeatRequest>,
) -> ApiResult<RunnerHeartbeatResponse> {
    // Prevent cross-runner access
    if runner_auth.runner_id != runner_id {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }

    // Validate status
    let _status: RunnerStatus = req.status.parse().map_err(|_| {
        api_err(
            StatusCode::BAD_REQUEST,
            "invalid_status",
            "Status must be one of: online, offline, busy, draining",
        )
    })?;

    let now = now_unix();
    let has_capabilities = req.capabilities.as_object().is_some_and(|o| !o.is_empty());

    let pool = &state.db;

    let previous = sqlx::query("SELECT name, custom_labels, metrics FROM runners WHERE id = ?1")
        .bind(&runner_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, runner_id = %runner_id, "failed to load runner for heartbeat");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to update runner",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Runner not found"))?;
    let runner_name: String = previous.get("name");
    let previous_pressure = previous
        .get::<Option<String>, _>("metrics")
        .and_then(|raw| serde_json::from_str::<RunnerMetrics>(&raw).ok())
        .and_then(|metrics| runner_disk_pressure(metrics.disk_free_bytes));

    let mut update = QueryBuilder::<Sqlite>::new("UPDATE runners SET status = ");
    update
        .push_bind(&req.status)
        .push(", last_heartbeat_at = ")
        .push_bind(now)
        .push(", updated_at = ")
        .push_bind(now);
    // Only overwrite capabilities when the runner sends a non-empty object
    if has_capabilities {
        let custom_labels = json_labels(&previous.get::<String, _>("custom_labels"));
        let labels = effective_runner_labels(&req.capabilities, &custom_labels);
        update
            .push(", capabilities = ")
            .push_bind(
                serde_json::to_string(&req.capabilities).unwrap_or_else(|_| "{}".to_string()),
            )
            .push(", labels = ")
            .push_bind(serde_json::to_string(&labels).unwrap_or_else(|_| "[]".to_string()));
    }
    let metrics = req.metrics.map(|metrics| RunnerMetrics {
        collected_at: Some(now),
        ..metrics
    });
    if let Some(metrics) = &metrics {
        update
            .push(", metrics = ")
            .push_bind(serde_json::to_string(metrics).unwrap_or_default());
    }
    update.push(" WHERE id = ").push_bind(&runner_id);

    let result = update.build().execute(pool).await.map_err(|e| {
        error!(error = %e, runner_id = %runner_id, "failed to update runner heartbeat");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to update runner",
        )
    })?;

    if result.rows_affected() == 0 {
        return Err(api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Runner not found",
        ));
    }

    if let Some(metrics) = &metrics {
        let pressure = runner_disk_pressure(metrics.disk_free_bytes);
        if pressure != previous_pressure
            && let Err(error) =
                record_disk_pressure(pool, &runner_id, &runner_name, metrics, pressure).await
        {
            warn!(%error, runner_id = %runner_id, "failed to record runner disk pressure");
        }
    }

    // A runner reports the purge request it last completed; clear it unless a
    // newer request arrived since.
    let purged_at = req
        .capabilities
        .pointer("/caches/purged_at")
        .and_then(serde_json::Value::as_i64);
    let cache_purge_requested_at = settle_cache_purge_request(pool, &runner_id, purged_at)
        .await
        .map_err(|e| {
            error!(error = %e, runner_id = %runner_id, "failed to read runner cache purge request");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to update runner",
            )
        })?;

    let max_concurrent_builds: i64 =
        sqlx::query_scalar("SELECT max_concurrent_builds FROM runners WHERE id = ?1")
            .bind(&runner_id)
            .fetch_one(pool)
            .await
            .map_err(|e| {
                error!(error = %e, runner_id = %runner_id, "failed to read runner build limit");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to update runner",
                )
            })?;

    Ok(Json(RunnerHeartbeatResponse {
        cache_purge_requested_at,
        max_concurrent_builds: Some(
            max_concurrent_builds.clamp(1, i64::from(MAX_RUNNER_CONCURRENT_BUILDS)) as u32,
        ),
    }))
}

/// Clears a purge request the runner has completed and returns the one still
/// pending, if any.
async fn settle_cache_purge_request(
    pool: &sqlx::SqlitePool,
    runner_id: &str,
    purged_at: Option<i64>,
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar(
        "UPDATE runners SET cache_purge_requested_at = CASE \
           WHEN cache_purge_requested_at <= ?1 THEN NULL \
           ELSE cache_purge_requested_at END \
         WHERE id = ?2 RETURNING cache_purge_requested_at",
    )
    .bind(purged_at)
    .bind(runner_id)
    .fetch_one(pool)
    .await
}

/// `POST /v1/runners/{runner_id}/caches/purge` — ask a runner to delete its
/// dependency caches before its next build (admin/owner only).
pub async fn purge_runner_caches(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(runner_id): Path<String>,
) -> ApiResult<UpdateRunnerResponse> {
    check_permission(&state.enforcer, &auth.0.role, "runners", "write").await?;

    let pool = &state.db;
    let now = now_unix();
    let row = sqlx::query(
        "UPDATE runners SET cache_purge_requested_at = ?1, updated_at = ?1 \
         WHERE id = ?2 RETURNING *",
    )
    .bind(now)
    .bind(&runner_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, runner_id = %runner_id, "failed to request runner cache purge");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to request cache purge",
        )
    })?
    .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Runner not found"))?;

    let details = serde_json::json!({ "requested_by": auth.0.email }).to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "runner_cache_purge_requested",
        "runner",
        Some(&runner_id),
        Some(&details),
    )
    .await;
    info!(runner_id = %runner_id, requested_by = %auth.0.email, "runner cache purge requested");

    Ok(Json(UpdateRunnerResponse {
        runner: row_to_runner(&row),
    }))
}

/// Open, escalate or resolve the runner's low-disk incident. Called only when
/// the pressure level changes, so steady heartbeats do not bump the incident.
async fn record_disk_pressure(
    pool: &sqlx::SqlitePool,
    runner_id: &str,
    runner_name: &str,
    metrics: &RunnerMetrics,
    pressure: Option<RunnerDiskPressure>,
) -> anyhow::Result<()> {
    let deduplication_key = format!("runner-disk:{runner_id}");
    let Some(pressure) = pressure else {
        return incidents::resolve_incident(pool, &deduplication_key).await;
    };
    let severity = match pressure {
        RunnerDiskPressure::Warning => "warning",
        RunnerDiskPressure::Critical => "critical",
    };
    warn!(
        runner_id,
        disk_free_bytes = metrics.disk_free_bytes,
        severity,
        "runner disk space is low"
    );
    incidents::open_incident(
        pool,
        IncidentInput {
            deduplication_key: &deduplication_key,
            severity,
            reason: "low_disk",
            resource_kind: "runner",
            resource_id: runner_id,
            resource_name: runner_name,
            repair_action: "Free disk space",
            repair_url: "/settings/runners",
            audience_resource: "runners",
            audience_action: "write",
        },
    )
    .await?;
    Ok(())
}

/// SQL condition that holds while `$build`'s pipeline has a free slot under
/// its `concurrency.max_concurrent` limit. A missing, null or zero limit
/// means no limit. Builds claimed by a runner (`scheduled`), `assigned` or
/// `running` take a slot. The status list must stay identical to the partial
/// index `idx_builds_pipeline_active` (migration 077) so SQLite can use it.
macro_rules! pipeline_has_free_slot {
    ($build:literal) => {
        concat!(
            " AND NOT EXISTS ( \
               SELECT 1 FROM pipelines pl \
               WHERE pl.id = ",
            $build,
            ".pipeline_id \
                 AND json_extract(pl.concurrency, '$.max_concurrent') > 0 \
                 AND ( \
                   SELECT COUNT(*) FROM builds active \
                   WHERE active.pipeline_id = pl.id \
                     AND active.status IN ('scheduled', 'assigned', 'running') \
                 ) >= json_extract(pl.concurrency, '$.max_concurrent') \
             ) "
        )
    };
}

/// Atomically linearize a direct-runner claim against the operational pause.
///
/// The initial queue lookup chooses the oldest eligible build. Rechecking the
/// pause, source identity and the pipeline's `max_concurrent` limit in the
/// queued -> scheduled update closes races with an operator change, or with
/// another runner's claim, while a claim request is in flight. The limit is
/// race-safe because the slot COUNT and `SET status = 'scheduled'` run in the
/// same UPDATE statement, and SQLite runs one writer at a time, so two claims
/// cannot both take the last free slot. A build stuck in scheduled (requeued
/// after 60 s) or assigned (requeued when its 300 s lease expires) holds its
/// slot until it is requeued. The build moves on to assigned, bound to the
/// runner and its signing grant, in the same transaction, so an interrupted
/// claim never strands it in scheduled.
pub(crate) async fn claim_eligible_direct_runner_build(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    runner_id: &str,
    actor: &str,
    signing_token_hash: &str,
) -> Result<bool, (StatusCode, Json<ApiError>)> {
    let mut tx = pool.begin().await.map_err(|e| {
        error!(error = %e, "failed to start runner claim transaction");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;
    let now = now_unix();
    let result = sqlx::query(concat!(
        "UPDATE builds SET status = 'scheduled', updated_at = ?1 \
         WHERE id = ?2 AND status = 'queued' \
           AND (approval_state IS NULL OR approval_state != 'pending') ",
        pipeline_has_free_slot!("builds"),
        " AND EXISTS ( \
             SELECT 1 FROM runners runner WHERE runner.id = ?3 \
               AND NOT EXISTS ( \
                 SELECT 1 FROM json_each(builds.config_snapshot, '$.runs_on') required \
                 WHERE required.value NOT IN (SELECT value FROM json_each(runner.labels)) \
               ) \
               AND ( \
                 SELECT COUNT(*) FROM builds held \
                 WHERE held.runner_id = runner.id AND held.status IN ('assigned', 'running') \
               ) < MAX(runner.max_concurrent_builds, 1) \
           ) \
           AND EXISTS ( \
             SELECT 1 FROM projects p \
             JOIN integration_repositories r ON r.id = p.repository_id \
             JOIN integration_installations inst ON inst.id = r.installation_id \
             LEFT JOIN instance_preferences pref ON pref.id = 1 \
             WHERE p.id = builds.project_id \
               AND json_extract(builds.config_snapshot, '$.repository_id') = p.repository_id \
               AND COALESCE(pref.direct_macos_runner_paused, 0) = 0 \
               AND NOT EXISTS ( \
                 SELECT 1 FROM operator_incidents incident \
                 WHERE incident.status = 'open' \
                   AND incident.resource_kind = 'source' \
                   AND incident.resource_id = inst.integration_id \
                   AND incident.reason IN ('expired', 'rejected', 'refresh_failed') \
               ) \
           )",
    ))
    .bind(now)
    .bind(build_id)
    .bind(runner_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!(error = %e, build_id = %build_id, "failed to schedule eligible build");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;

    if result.rows_affected() == 0 {
        tx.rollback().await.ok();
        return Ok(false);
    }

    sqlx::query(
        "INSERT INTO build_events \
         (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, 'queued', 'scheduled', ?3, 'claimed by runner', ?4)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(build_id)
    .bind(actor)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!(error = %e, build_id = %build_id, "failed to record runner claim event");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;

    let assigned = sqlx::query(
        "UPDATE builds SET status = 'assigned', runner_id = ?1, ran_on_runner_id = ?1, signing_token_hash = ?2, updated_at = ?3 \
         WHERE id = ?4 AND status = 'scheduled' AND runner_id IS NULL",
    )
    .bind(runner_id)
    .bind(signing_token_hash)
    .bind(now)
    .bind(build_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!(error = %e, build_id = %build_id, "failed to assign claimed build");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;
    if assigned.rows_affected() != 1 {
        tx.rollback().await.ok();
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO build_events \
         (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, 'scheduled', 'assigned', ?3, 'assigned to runner', ?4)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(build_id)
    .bind(actor)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!(error = %e, build_id = %build_id, "failed to record runner assignment event");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;

    tx.commit().await.map_err(|e| {
        error!(error = %e, build_id = %build_id, "failed to commit runner claim");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;
    Ok(true)
}

async fn fail_credential_blocked_builds(
    pool: &sqlx::SqlitePool,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let blocked = sqlx::query(
        "SELECT b.id, incident.repair_url \
         FROM builds b \
         JOIN projects p ON p.id = b.project_id \
         JOIN integration_repositories r ON r.id = p.repository_id \
         JOIN integration_installations inst ON inst.id = r.installation_id \
         JOIN operator_incidents incident \
           ON incident.resource_kind = 'source' \
          AND incident.resource_id = inst.integration_id \
          AND incident.status = 'open' \
          AND incident.reason IN ('expired', 'rejected', 'refresh_failed') \
         WHERE b.status = 'queued' \
           AND json_extract(b.config_snapshot, '$.repository_id') = p.repository_id",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| {
        error!(%error, "failed to run source credential build preflight");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to check source credentials",
        )
    })?;

    for row in blocked {
        let build_id: String = row.get("id");
        let repair_url: String = row.get("repair_url");
        let reason = format!("Source credentials require action. Repair: {repair_url}");
        let now = now_unix();
        let mut tx = pool.begin().await.map_err(|error| {
            error!(%error, build_id, "failed to start credential preflight failure");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fail build",
            )
        })?;
        let result = sqlx::query(
            "UPDATE builds SET status = 'failed', finished_at = ?1, updated_at = ?1 \
             WHERE id = ?2 AND status = 'queued'",
        )
        .bind(now)
        .bind(&build_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            error!(%error, build_id, "failed source credential build preflight");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fail build",
            )
        })?;
        if result.rows_affected() == 1 {
            sqlx::query(
                "INSERT INTO build_events \
                 (id, build_id, from_status, to_status, actor, reason, created_at) \
                 VALUES (?1, ?2, 'queued', 'failed', 'system:credential-preflight', ?3, ?4)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&build_id)
            .bind(&reason)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(|error| {
                error!(%error, build_id, "failed to record credential preflight event");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to fail build",
                )
            })?;
        }
        tx.commit().await.map_err(|error| {
            error!(%error, build_id, "failed to commit credential preflight failure");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fail build",
            )
        })?;
    }
    Ok(())
}

const NEXT_ELIGIBLE_BUILD_SQL: &str = concat!(
    "SELECT b.* FROM builds b \
     JOIN projects p ON p.id = b.project_id \
     JOIN integration_repositories r ON r.id = p.repository_id \
     JOIN integration_installations inst ON inst.id = r.installation_id \
     JOIN runners runner ON runner.id = ?1 \
     LEFT JOIN instance_preferences pref ON pref.id = 1 \
     WHERE b.status = 'queued' \
       AND (b.approval_state IS NULL OR b.approval_state != 'pending') ",
    pipeline_has_free_slot!("b"),
    " AND NOT EXISTS ( \
         SELECT 1 FROM json_each(b.config_snapshot, '$.runs_on') required \
         WHERE required.value NOT IN (SELECT value FROM json_each(runner.labels)) \
       ) \
       AND json_extract(b.config_snapshot, '$.repository_id') = p.repository_id \
       AND COALESCE(pref.direct_macos_runner_paused, 0) = 0 \
       AND ( \
         SELECT COUNT(*) FROM builds held \
         WHERE held.runner_id = runner.id AND held.status IN ('assigned', 'running') \
       ) < MAX(runner.max_concurrent_builds, 1) \
       AND NOT EXISTS ( \
         SELECT 1 FROM operator_incidents incident \
         WHERE incident.status = 'open' \
           AND incident.resource_kind = 'source' \
           AND incident.resource_id = inst.integration_id \
           AND incident.reason IN ('expired', 'rejected', 'refresh_failed') \
       ) \
     ORDER BY b.queued_at ASC, b.id ASC LIMIT 1",
);

/// The oldest queued build this runner may take.
///
/// A missing repository remains ineligible. Missing preferences means the
/// ordinary running state. Filtering before ordering prevents blocked work,
/// work that needs labels this runner lacks, and work from a pipeline already
/// at its `max_concurrent` limit, from starving later eligible builds. A
/// pipeline with no limit runs as many builds as the runners have slots. A
/// runner already running `max_concurrent_builds` builds gets none.
async fn next_eligible_build(
    pool: &sqlx::SqlitePool,
    runner_id: &str,
) -> sqlx::Result<Option<sqlx::sqlite::SqliteRow>> {
    sqlx::query(NEXT_ELIGIBLE_BUILD_SQL)
        .bind(runner_id)
        .fetch_optional(pool)
        .await
}

/// Ends the builds a runner still holds once it can no longer be running
/// them: an assigned build goes back to the queue, a running one fails with
/// `reason`. Returns the IDs of the builds it failed.
pub(crate) async fn release_runner_builds(
    pool: &sqlx::SqlitePool,
    scheduler: &crate::scheduler::Scheduler,
    runner_id: &str,
    reason: &str,
) -> sqlx::Result<Vec<String>> {
    release_runner_builds_except(pool, scheduler, runner_id, &[], reason).await
}

/// [`release_runner_builds`], except for the builds in `active`, which the
/// runner says it is still running.
pub(crate) async fn release_runner_builds_except(
    pool: &sqlx::SqlitePool,
    scheduler: &crate::scheduler::Scheduler,
    runner_id: &str,
    active: &[String],
    reason: &str,
) -> sqlx::Result<Vec<String>> {
    let rows = sqlx::query(
        "SELECT id, status FROM builds \
         WHERE runner_id = ?1 AND status IN ('assigned', 'running')",
    )
    .bind(runner_id)
    .fetch_all(pool)
    .await?;

    let mut failed = Vec::new();
    for row in rows {
        let build_id: String = row.get("id");
        if active.contains(&build_id) {
            continue;
        }
        let from_status: String = row.get("status");
        let target = if from_status == "running" {
            BuildStatus::Failed
        } else {
            BuildStatus::Queued
        };
        match transition_build(pool, &build_id, target, Some("system"), Some(reason)).await {
            Ok(_) => {
                info!(build_id = %build_id, runner_id = %runner_id, to = %target, reason, "released build held by runner");
                if target == BuildStatus::Failed {
                    scheduler.publish_event(crate::scheduler::BuildStateEvent {
                        build_id: build_id.clone(),
                        from_status: Some(from_status),
                        to_status: target.to_string(),
                        actor: Some("system".to_string()),
                        reason: Some(reason.to_string()),
                        timestamp: now_unix(),
                    });
                    failed.push(build_id);
                }
            }
            // The runner reported, or someone canceled, in the meantime.
            Err(e) => {
                warn!(build_id = %build_id, runner_id = %runner_id, error = ?e, "could not release build held by runner");
            }
        }
    }
    Ok(failed)
}

/// `POST /v1/runners/{runner_id}/claim` — runner claims next available build.
pub async fn claim_job(
    State(state): State<Arc<AppState>>,
    Path(runner_id): Path<String>,
    runner_auth: RunnerAuth,
    Json(req): Json<ClaimJobRequest>,
) -> ApiResult<ClaimJobResponse> {
    if runner_auth.runner_id != runner_id {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }
    if req.protocol_version != RUNNER_PROTOCOL_VERSION {
        return Err(api_err(
            StatusCode::CONFLICT,
            "runner_protocol_mismatch",
            format!(
                "Runner protocol {} is unsupported; expected {}",
                req.protocol_version, RUNNER_PROTOCOL_VERSION
            ),
        ));
    }

    let pool = &state.db;

    // A runner names the builds it is still running when it claims, so any
    // other build still bound to it was lost, for example to a crash or
    // restart. Older runners name none, since they claim only when idle.
    release_runner_builds_except(
        pool,
        &state.scheduler,
        &runner_id,
        &req.active_build_ids,
        "The runner restarted or moved on without reporting this build's result",
    )
    .await
    .map_err(|e| {
        error!(error = %e, runner_id = %runner_id, "failed to release builds held by runner");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to claim build",
        )
    })?;

    fail_credential_blocked_builds(pool).await?;

    let build_row = next_eligible_build(pool, &runner_id).await.map_err(|e| {
        error!(error = %e, "failed to query queued builds");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to query builds",
        )
    })?;

    let build_row = match build_row {
        Some(row) => row,
        None => return Ok(Json(ClaimJobResponse { job: None })),
    };

    let build_id: String = build_row.get("id");
    let project_id: String = build_row.get("project_id");
    let pipeline_id: String = build_row.get("pipeline_id");
    let build_number: i64 = build_row.get("build_number");
    let config_snapshot_str: String = build_row.get("config_snapshot");
    let mut config_snapshot: serde_json::Value =
        serde_json::from_str(&config_snapshot_str).unwrap_or_default();
    let commit_sha: Option<String> = build_row.get("commit_sha");
    let branch: Option<String> = build_row.get("branch");

    let source_row = sqlx::query(
        "SELECT i.provider, r.full_name \
         FROM builds b \
         JOIN integration_repositories r \
           ON r.id = json_extract(b.config_snapshot, '$.repository_id') \
         JOIN integration_installations inst ON inst.id = r.installation_id \
         JOIN integrations i ON i.id = inst.integration_id \
         WHERE b.id = ?1",
    )
    .bind(&build_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, project_id = %project_id, "failed to resolve runner checkout source");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to resolve checkout",
        )
    })?;
    if let Some(source) = source_row
        && source.get::<String, _>("provider") == "gitlab"
        && let Some(snapshot) = config_snapshot.as_object_mut()
    {
        let full_name: String = source.get("full_name");
        let encoded_name = full_name
            .split('/')
            .map(|part| urlencoding::encode(part).into_owned())
            .collect::<Vec<_>>()
            .join("/");
        snapshot.insert(
            "checkout_proxy_path".to_string(),
            format!("/v1/runners/{runner_id}/jobs/{build_id}/gitlab/{encoded_name}.git").into(),
        );
    }

    // The runner checks a repository file's `runs_on` against these, since the
    // scheduler only sees the pipeline's.
    let runner_labels: Option<String> =
        sqlx::query_scalar("SELECT labels FROM runners WHERE id = ?1")
            .bind(&runner_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| {
                error!(error = %e, runner_id = %runner_id, "failed to load runner labels");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to claim build",
                )
            })?;
    if let Some(snapshot) = config_snapshot.as_object_mut() {
        snapshot.insert(
            "runner_labels".to_string(),
            json_labels(runner_labels.as_deref().unwrap_or("[]")).into(),
        );
    }

    let retry_steps = crate::step_retry::retry_steps_from_snapshot(&config_snapshot);
    let actor_str = format!("runner:{runner_id}");

    // Bind an unguessable signing grant to this active assignment. The raw
    // capability is returned once to the trusted runner parent and never
    // persisted or exposed to repository-controlled child processes.
    let signing_token = generate_token();
    let signing_token_hash = hash_token(&signing_token);

    // Atomically take the build from queued to assigned while rechecking the
    // policy gates. A successful update is the linearization point for drain
    // behavior.
    if !claim_eligible_direct_runner_build(
        pool,
        &build_id,
        &runner_id,
        &actor_str,
        &signing_token_hash,
    )
    .await?
    {
        return Ok(Json(ClaimJobResponse { job: None }));
    }

    let now = now_unix();
    let lease_expires_at = now + 300; // 5 minutes

    info!(
        build_id = %build_id,
        runner_id = %runner_id,
        build_number = build_number,
        "build claimed by runner"
    );

    Ok(Json(ClaimJobResponse {
        job: Some(ClaimedJob {
            build_id,
            project_id,
            pipeline_id,
            build_number,
            config_snapshot,
            commit_sha,
            branch,
            lease_expires_at,
            signing_token,
            retry_steps,
        }),
    }))
}

/// `POST /v1/runners/{runner_id}/jobs/{job_id}/status` — runner reports job status.
pub async fn update_job_status(
    State(state): State<Arc<AppState>>,
    Path((runner_id, job_id)): Path<(String, String)>,
    runner_auth: RunnerAuth,
    Json(req): Json<UpdateJobStatusRequest>,
) -> ApiResult<BuildDetailResponse> {
    if runner_auth.runner_id != runner_id {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }

    let pool = &state.db;

    // Verify build exists and belongs to this runner
    let build_row = sqlx::query("SELECT runner_id FROM builds WHERE id = ?1")
        .bind(&job_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch build");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;

    let build_runner_id: Option<String> = build_row.get("runner_id");
    if build_runner_id.as_deref() != Some(&runner_id) {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "This build is not assigned to your runner",
        ));
    }

    // Parse target status
    let target_status: BuildStatus = req.status.parse().map_err(|_| {
        api_err(
            StatusCode::BAD_REQUEST,
            "invalid_status",
            format!("Unknown build status: {}", req.status),
        )
    })?;

    // Runners can only set: Running, Succeeded, Failed
    if !matches!(
        target_status,
        BuildStatus::Running | BuildStatus::Succeeded | BuildStatus::Failed
    ) {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_runner_status",
            format!(
                "Runners can only set status to running, succeeded, or failed (got: {})",
                req.status
            ),
        ));
    }

    let actor_str = format!("runner:{runner_id}");
    let reason = req
        .error_message
        .as_deref()
        .unwrap_or("status update from runner");

    // The status change and the runner's results commit together, so a
    // failed write never leaves a terminal build without its step results.
    let steps_json = (!req.steps.is_empty())
        .then(|| serde_json::to_string(&req.steps).unwrap_or_else(|_| "[]".to_string()));
    let budgets_json = req.size_budgets.as_ref().map(|budgets| {
        let budgets = checked_file_size_budgets(&job_id, budgets);
        serde_json::to_string(&budgets).unwrap_or_else(|_| "[]".to_string())
    });
    let results = (!req.steps.is_empty() || req.exit_code.is_some() || budgets_json.is_some())
        .then_some(RunnerResults {
            step_results: steps_json.as_deref(),
            exit_code: req.exit_code,
            file_size_budgets: budgets_json.as_deref(),
        });
    let build = transition_build_with_results(
        pool,
        &job_id,
        target_status,
        Some(&actor_str),
        Some(reason),
        results,
    )
    .await?;

    // Fetch events for the response
    let events = fetch_build_events(pool, &job_id).await?;

    // Publish event for notification dispatch on terminal statuses
    if target_status.is_terminal() {
        state
            .scheduler
            .publish_event(crate::scheduler::BuildStateEvent {
                build_id: job_id.clone(),
                from_status: None,
                to_status: target_status.to_string(),
                actor: Some(actor_str.clone()),
                reason: Some(reason.to_string()),
                timestamp: crate::util::now_unix(),
            });
    }

    info!(
        build_id = %job_id,
        runner_id = %runner_id,
        new_status = %req.status,
        "runner updated job status"
    );

    Ok(Json(BuildDetailResponse {
        build,
        events,
        retryable_steps: Vec::new(),
        queue: None,
        retention: None,
        release_notes: None,
        retries: Vec::new(),
    }))
}

/// Longest commit title or author name stored; longer values are cut.
const BUILD_IDENTITY_TEXT_LIMIT: usize = 200;

fn identity_text(value: Option<&str>) -> Option<String> {
    let value = value?.lines().next()?.trim();
    if value.is_empty() {
        return None;
    }
    Some(value.chars().take(BUILD_IDENTITY_TEXT_LIMIT).collect())
}

/// Stores what the runner reported, on a build still assigned to it. A
/// value it left out keeps what the build has. Returns false when the build
/// is not the runner's.
async fn store_build_identity(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    runner_id: &str,
    identity: &ReportBuildIdentityRequest,
) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query(
        "UPDATE builds SET \
             commit_title = COALESCE(?1, commit_title), \
             commit_author = COALESCE(?2, commit_author), \
             version_name = COALESCE(?3, version_name), \
             version_code = COALESCE(?4, version_code), \
             updated_at = ?5 \
         WHERE id = ?6 AND runner_id = ?7",
    )
    .bind(identity_text(identity.commit_title.as_deref()))
    .bind(identity_text(identity.commit_author.as_deref()))
    .bind(identity_text(identity.version_name.as_deref()))
    .bind(identity.version_code.filter(|code| *code > 0))
    .bind(crate::util::now_unix())
    .bind(build_id)
    .bind(runner_id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated > 0)
}

/// `POST /v1/runners/{runner_id}/jobs/{job_id}/identity` — the runner
/// reports the commit title and author and the app version after checkout.
pub async fn report_build_identity(
    State(state): State<Arc<AppState>>,
    Path((runner_id, job_id)): Path<(String, String)>,
    runner_auth: RunnerAuth,
    Json(req): Json<ReportBuildIdentityRequest>,
) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    if runner_auth.runner_id != runner_id {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }
    let updated = store_build_identity(&state.db, &job_id, &runner_id, &req)
        .await
        .map_err(|e| {
            error!(error = %e, build_id = %job_id, "failed to store build identity");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to store build identity",
            )
        })?;
    if !updated {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "This build is not assigned to your runner",
        ));
    }
    // Notes and the build's changes may need the source provider, so they
    // never hold up the runner.
    tokio::spawn(crate::version_notes::after_identity(
        state.clone(),
        crate::version_notes::ReportedIdentity {
            build_id: job_id,
            release_notes: req.release_notes,
        },
    ));
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /v1/runners/{runner_id}/jobs/{job_id}` — check build status (for runner cancellation polling).
pub async fn get_job_status(
    State(state): State<Arc<AppState>>,
    Path((runner_id, job_id)): Path<(String, String)>,
    runner_auth: RunnerAuth,
) -> ApiResult<JobStatusResponse> {
    if runner_auth.runner_id != runner_id {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }

    let pool = &state.db;

    let row = sqlx::query("SELECT status, runner_id FROM builds WHERE id = ?1")
        .bind(&job_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch build status");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;

    let build_runner_id: Option<String> = row.get("runner_id");
    if build_runner_id.as_deref() != Some(&runner_id) {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "This build is not assigned to your runner",
        ));
    }

    let status: String = row.get("status");
    Ok(Json(JobStatusResponse { status }))
}

/// `GET /v1/runners/{runner_id}` — get a single runner (admin/owner only).
pub async fn get_runner(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(runner_id): Path<String>,
) -> ApiResult<UpdateRunnerResponse> {
    check_permission(&state.enforcer, &auth.0.role, "runners", "read").await?;

    let pool = &state.db;

    let row = sqlx::query("SELECT * FROM runners WHERE id = ?1")
        .bind(&runner_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, runner_id = %runner_id, "failed to fetch runner");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch runner",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Runner not found"))?;

    Ok(Json(UpdateRunnerResponse {
        runner: row_to_runner(&row),
    }))
}

#[derive(Debug, Deserialize)]
pub struct ListRunnersQuery {
    pub q: Option<String>,
    pub sort: Option<String>,
    pub direction: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// `GET /v1/runners` — list runners (admin/owner only).
pub async fn list_runners(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Query(params): Query<ListRunnersQuery>,
) -> ApiResult<ListRunnersResponse> {
    check_permission(&state.enforcer, &auth.0.role, "runners", "read").await?;

    let pool = &state.db;

    let limit = params.limit.unwrap_or(20).clamp(1, 100);
    let offset = params.offset.unwrap_or(0).max(0);
    let search = params.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    let order = match params.sort.as_deref() {
        Some("name") => "name",
        Some("status") => "status",
        Some("last_heartbeat_at") => "last_heartbeat_at",
        _ => "created_at",
    };
    let direction = if params.direction.as_deref() == Some("asc") {
        "ASC"
    } else {
        "DESC"
    };

    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM runners");
    if let Some(search) = search {
        count
            .push(" WHERE lower(name || ' ' || id || ' ' || status || ' ' || COALESCE(registered_by, 'embedded') || ' ' || capabilities || ' ' || labels) LIKE ")
            .push_bind(format!("%{}%", search.to_lowercase()));
    }
    let total: i64 = count
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to count runners");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to list runners",
            )
        })?;
    let online_total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM runners WHERE status IN ('online', 'busy')")
            .fetch_one(pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to count online runners");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to list runners",
                )
            })?;

    let mut query = QueryBuilder::<Sqlite>::new("SELECT * FROM runners");
    if let Some(search) = search {
        query
            .push(" WHERE lower(name || ' ' || id || ' ' || status || ' ' || COALESCE(registered_by, 'embedded') || ' ' || capabilities || ' ' || labels) LIKE ")
            .push_bind(format!("%{}%", search.to_lowercase()));
    }
    query
        .push(" ORDER BY ")
        .push(order)
        .push(" ")
        .push(direction)
        .push(", id ASC LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);

    let rows = query.build().fetch_all(pool).await.map_err(|e| {
        error!(error = %e, "failed to list runners");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list runners",
        )
    })?;

    let runners = rows.iter().map(row_to_runner).collect();

    let queue = sqlx::query(
        "SELECT COUNT(*) AS queued_total, \
                COALESCE(SUM(NOT EXISTS ( \
                  SELECT 1 FROM runners runner \
                  WHERE runner.status IN ('online', 'busy') \
                    AND NOT EXISTS ( \
                      SELECT 1 FROM json_each(b.config_snapshot, '$.runs_on') required \
                      WHERE required.value NOT IN (SELECT value FROM json_each(runner.labels)) \
                    ) \
                )), 0) AS unmatched_queued_total \
         FROM builds b WHERE b.status = 'queued' \
           AND (b.approval_state IS NULL OR b.approval_state != 'pending')",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to count queued builds");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list runners",
        )
    })?;

    Ok(Json(ListRunnersResponse {
        runners,
        total,
        online_total,
        queued_total: queue.get("queued_total"),
        unmatched_queued_total: queue.get("unmatched_queued_total"),
    }))
}

/// `PATCH /v1/runners/{runner_id}` — rename a runner or set its labels (admin/owner only).
pub async fn update_runner(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(runner_id): Path<String>,
    Json(req): Json<UpdateRunnerRequest>,
) -> ApiResult<UpdateRunnerResponse> {
    check_permission(&state.enforcer, &auth.0.role, "runners", "write").await?;

    let name = req.name.as_deref().map(str::trim);
    if name.is_none() && req.custom_labels.is_none() && req.max_concurrent_builds.is_none() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Provide a runner name, custom labels or a concurrent build limit",
        ));
    }
    if req
        .max_concurrent_builds
        .is_some_and(|max| !(1..=MAX_RUNNER_CONCURRENT_BUILDS).contains(&max))
    {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_max_concurrent_builds",
            format!("Concurrent builds must be between 1 and {MAX_RUNNER_CONCURRENT_BUILDS}"),
        ));
    }
    if name.is_some_and(|name| name.is_empty() || name.len() > 255) {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_name",
            "Runner name must be between 1 and 255 characters",
        ));
    }
    let custom_labels = req
        .custom_labels
        .as_deref()
        .map(normalize_runner_labels)
        .transpose()
        .map_err(|error| api_err(StatusCode::BAD_REQUEST, "invalid_labels", error))?;

    let now = now_unix();
    let pool = &state.db;

    let existing = sqlx::query(
        "SELECT name, registered_by, capabilities, custom_labels, max_concurrent_builds \
         FROM runners WHERE id = ?1",
    )
    .bind(&runner_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, runner_id = %runner_id, "failed to fetch runner");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch runner",
        )
    })?
    .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Runner not found"))?;

    let previous_name: String = existing.get("name");
    let registered_by: Option<String> = existing.get("registered_by");

    if let Some(name) = name
        && previous_name != name
    {
        // Labels are scheduling policy, not identity, so managed runners keep
        // them editable; only the name is owned by the daemon.
        if registered_by.is_none() {
            return Err(api_err(
                StatusCode::CONFLICT,
                "managed_runner_locked",
                "Managed runner name cannot be changed",
            ));
        }

        sqlx::query("UPDATE runners SET name = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(name)
            .bind(now)
            .bind(&runner_id)
            .execute(pool)
            .await
            .map_err(|e| {
                error!(error = %e, runner_id = %runner_id, "failed to rename runner");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to update runner",
                )
            })?;

        let details = serde_json::json!({
            "previous_name": previous_name,
            "new_name": name,
            "updated_by": auth.0.email,
        })
        .to_string();
        let _ = write_audit_log(
            pool,
            Some(&auth.0.user_id),
            "runner_renamed",
            "runner",
            Some(&runner_id),
            Some(&details),
        )
        .await;

        info!(
            runner_id = %runner_id,
            previous_name = %previous_name,
            new_name = %name,
            updated_by = %auth.0.email,
            "runner renamed"
        );
    }

    let previous_labels = json_labels(&existing.get::<String, _>("custom_labels"));
    if let Some(custom_labels) = custom_labels
        && custom_labels != previous_labels
    {
        let capabilities: serde_json::Value =
            serde_json::from_str(&existing.get::<String, _>("capabilities")).unwrap_or_default();
        let labels = effective_runner_labels(&capabilities, &custom_labels);
        sqlx::query(
            "UPDATE runners SET custom_labels = ?1, labels = ?2, updated_at = ?3 WHERE id = ?4",
        )
        .bind(serde_json::to_string(&custom_labels).unwrap_or_else(|_| "[]".to_string()))
        .bind(serde_json::to_string(&labels).unwrap_or_else(|_| "[]".to_string()))
        .bind(now)
        .bind(&runner_id)
        .execute(pool)
        .await
        .map_err(|e| {
            error!(error = %e, runner_id = %runner_id, "failed to update runner labels");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to update runner",
            )
        })?;

        let details = serde_json::json!({
            "previous_labels": previous_labels,
            "new_labels": custom_labels,
            "updated_by": auth.0.email,
        })
        .to_string();
        let _ = write_audit_log(
            pool,
            Some(&auth.0.user_id),
            "runner_labels_updated",
            "runner",
            Some(&runner_id),
            Some(&details),
        )
        .await;
    }

    let previous_max: i64 = existing.get("max_concurrent_builds");
    if let Some(max) = req.max_concurrent_builds
        && i64::from(max) != previous_max
    {
        sqlx::query("UPDATE runners SET max_concurrent_builds = ?1, updated_at = ?2 WHERE id = ?3")
            .bind(i64::from(max))
            .bind(now)
            .bind(&runner_id)
            .execute(pool)
            .await
            .map_err(|e| {
                error!(error = %e, runner_id = %runner_id, "failed to update runner build limit");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to update runner",
                )
            })?;

        let details = serde_json::json!({
            "previous_max_concurrent_builds": previous_max,
            "new_max_concurrent_builds": max,
            "updated_by": auth.0.email,
        })
        .to_string();
        let _ = write_audit_log(
            pool,
            Some(&auth.0.user_id),
            "runner_concurrency_updated",
            "runner",
            Some(&runner_id),
            Some(&details),
        )
        .await;
    }

    let row = sqlx::query("SELECT * FROM runners WHERE id = ?1")
        .bind(&runner_id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, runner_id = %runner_id, "failed to reload runner");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to load runner",
            )
        })?;

    Ok(Json(UpdateRunnerResponse {
        runner: row_to_runner(&row),
    }))
}

/// `DELETE /v1/runners/{runner_id}` — delete an unused user-registered runner.
pub async fn delete_runner(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(runner_id): Path<String>,
) -> Result<StatusCode, (StatusCode, Json<ApiError>)> {
    check_permission(&state.enforcer, &auth.0.role, "runners", "delete").await?;

    let pool = &state.db;
    let mut transaction = pool.begin().await.map_err(|error| {
        error!(%error, runner_id = %runner_id, "failed to begin runner delete transaction");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to delete runner",
        )
    })?;
    let runner_actor = format!("runner:{runner_id}");
    let deleted = sqlx::query(
        "DELETE FROM runners \
         WHERE id = ?1 \
           AND registered_by IS NOT NULL \
           AND NOT EXISTS (SELECT 1 FROM builds WHERE runner_id = ?1) \
           AND NOT EXISTS ( \
             SELECT 1 FROM build_events WHERE actor = ?2 \
           )",
    )
    .bind(&runner_id)
    .bind(&runner_actor)
    .execute(&mut *transaction)
    .await
    .map_err(|error| {
        error!(%error, runner_id = %runner_id, "failed to delete runner");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to delete runner",
        )
    })?;

    if deleted.rows_affected() == 0 {
        let existing = sqlx::query(
            "SELECT registered_by, \
                    EXISTS (SELECT 1 FROM builds WHERE runner_id = ?1) \
                      OR EXISTS (SELECT 1 FROM build_events WHERE actor = ?2) AS has_builds \
             FROM runners WHERE id = ?1",
        )
        .bind(&runner_id)
        .bind(&runner_actor)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(|error| {
            error!(%error, runner_id = %runner_id, "failed to inspect runner after delete refusal");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to delete runner",
            )
        })?;
        transaction.rollback().await.ok();

        let Some(existing) = existing else {
            return Err(api_err(
                StatusCode::NOT_FOUND,
                "not_found",
                "Runner not found",
            ));
        };
        let registered_by: Option<String> = existing.get("registered_by");
        if registered_by.is_none() {
            return Err(api_err(
                StatusCode::CONFLICT,
                "managed_runner_locked",
                "Managed runners cannot be deleted through this endpoint",
            ));
        }
        let has_builds: bool = existing.get("has_builds");
        if has_builds {
            return Err(api_err(
                StatusCode::CONFLICT,
                "runner_has_builds",
                "Runners with builds cannot be deleted",
            ));
        }
        return Err(api_err(
            StatusCode::CONFLICT,
            "runner_delete_conflict",
            "Runner state changed before it could be deleted",
        ));
    }

    let details = serde_json::json!({
        "deleted_by": auth.0.email,
    })
    .to_string();
    sqlx::query(
        "INSERT INTO audit_logs \
         (actor_id, action, resource_type, resource_id, details, created_at, token_id, token_name) \
         VALUES (?1, 'runner_deleted', 'runner', ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(&auth.0.user_id)
    .bind(&runner_id)
    .bind(&details)
    .bind(now_unix())
    .bind(auth.0.token_id())
    .bind(auth.0.token_name())
    .execute(&mut *transaction)
    .await
    .map_err(|error| {
        error!(%error, runner_id = %runner_id, "failed to audit runner deletion");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to delete runner",
        )
    })?;
    transaction.commit().await.map_err(|error| {
        error!(%error, runner_id = %runner_id, "failed to commit runner deletion");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to delete runner",
        )
    })?;

    if let Err(error) = incidents::resolve_incident(pool, &format!("runner-disk:{runner_id}")).await
    {
        warn!(%error, runner_id = %runner_id, "failed to resolve deleted runner's disk incident");
    }

    info!(
        runner_id = %runner_id,
        deleted_by = %auth.0.email,
        "runner deleted"
    );
    Ok(StatusCode::NO_CONTENT)
}

/// Longest `source` kept for a runner-sent budget.
const MAX_BUDGET_SOURCE_CHARS: usize = 128;

/// The runner-sent `.oore.yaml` budgets worth keeping: valid ones, at most one
/// per platform, with a short single-line `source`. The runner validated the
/// file already; this guards the snapshot against a runner that did not.
fn checked_file_size_budgets(
    build_id: &str,
    budgets: &[oore_contract::TargetSizeBudget],
) -> Vec<oore_contract::TargetSizeBudget> {
    let mut kept: Vec<oore_contract::TargetSizeBudget> = Vec::new();
    for budget in budgets {
        let source: String = budget
            .source
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(MAX_BUDGET_SOURCE_CHARS)
            .collect();
        // The check's Budget column shows the source; never leave it empty.
        let source = if source.trim().is_empty() {
            ".oore.yaml".to_string()
        } else {
            source
        };
        let errors = budget.budget.validate_at(&source);
        if !errors.is_empty() {
            warn!(build_id, errors = %errors.join("; "), "dropped an invalid size budget the runner sent");
            continue;
        }
        if kept.iter().any(|seen| seen.platform == budget.platform) {
            warn!(build_id, source = %source, "dropped a second size budget for one platform");
            continue;
        }
        kept.push(oore_contract::TargetSizeBudget {
            platform: budget.platform.clone(),
            source,
            budget: budget.budget.clone(),
        });
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1024 * 1024 * 1024;

    async fn pool() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u1', 'owner@example.com', 'sub', 'owner', 0, 0)",
            "INSERT INTO integrations (id, provider, auth_mode, created_by, created_at, updated_at) \
             VALUES ('i1', 'github', 'github_app', 'u1', 0, 0)",
            "INSERT INTO integration_installations (id, integration_id, external_id, account_name, created_at, updated_at) \
             VALUES ('inst1', 'i1', '1', 'acme', 0, 0)",
            "INSERT INTO integration_repositories (id, installation_id, external_id, full_name, created_at, updated_at) \
             VALUES ('repo1', 'inst1', '1', 'acme/app', 0, 0)",
            "INSERT INTO projects (id, name, created_by, repository_id, created_at, updated_at) \
             VALUES ('p1', 'App', 'u1', 'repo1', 0, 0)",
            "INSERT INTO pipelines (id, project_id, name, created_at, updated_at) VALUES ('pl1', 'p1', 'main', 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        pool
    }

    async fn insert_runner(pool: &sqlx::SqlitePool, id: &str, os: &str) {
        let capabilities = serde_json::json!({ "os": os, "arch": "aarch64" });
        let labels = effective_runner_labels(&capabilities, &[]);
        sqlx::query(
            "INSERT INTO runners (id, name, token_hash, status, capabilities, labels, created_at, updated_at) \
             VALUES (?1, ?1, ?1, 'online', ?2, ?3, 0, 0)",
        )
        .bind(id)
        .bind(capabilities.to_string())
        .bind(serde_json::to_string(&labels).unwrap())
        .execute(pool)
        .await
        .unwrap();
    }

    async fn queue_build(pool: &sqlx::SqlitePool, id: &str, number: i64, runs_on: &[&str]) {
        let snapshot = serde_json::json!({ "repository_id": "repo1", "runs_on": runs_on });
        sqlx::query(
            "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, config_snapshot, queued_at, created_at, updated_at) \
             VALUES (?1, 'p1', 'pl1', ?2, 'queued', 'manual', ?3, ?2, 0, 0)",
        )
        .bind(id)
        .bind(number)
        .bind(snapshot.to_string())
        .execute(pool)
        .await
        .unwrap();
    }

    async fn next_build_id(pool: &sqlx::SqlitePool, runner_id: &str) -> Option<String> {
        next_eligible_build(pool, runner_id)
            .await
            .unwrap()
            .map(|row| row.get("id"))
    }

    #[tokio::test]
    async fn runner_reports_build_identity_for_its_own_build() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "b1", 1, &[]).await;
        sqlx::query("UPDATE builds SET status = 'running', runner_id = 'mac' WHERE id = 'b1'")
            .execute(&pool)
            .await
            .unwrap();
        let identity = ReportBuildIdentityRequest {
            commit_title: Some("Fix saved addresses\nlonger body".to_string()),
            commit_author: Some(" Mina Patel ".to_string()),
            version_name: Some("2.5.1".to_string()),
            version_code: Some(146),
            release_notes: None,
        };
        assert!(
            !store_build_identity(&pool, "b1", "other", &identity)
                .await
                .unwrap()
        );
        assert!(
            store_build_identity(&pool, "b1", "mac", &identity)
                .await
                .unwrap()
        );
        // A later report without a title keeps the stored one.
        assert!(
            store_build_identity(&pool, "b1", "mac", &ReportBuildIdentityRequest::default())
                .await
                .unwrap()
        );
        let row = sqlx::query("SELECT * FROM builds WHERE id = 'b1'")
            .fetch_one(&pool)
            .await
            .unwrap();
        let build = crate::builds::row_to_build(&row);
        assert_eq!(build.commit_title.as_deref(), Some("Fix saved addresses"));
        assert_eq!(build.commit_author.as_deref(), Some("Mina Patel"));
        assert_eq!(build.version_name.as_deref(), Some("2.5.1"));
        assert_eq!(build.version_code, Some(146));
    }

    #[tokio::test]
    async fn linux_build_never_lands_on_a_macos_runner() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        insert_runner(&pool, "linux", "linux").await;
        queue_build(&pool, "linux-build", 1, &["linux"]).await;
        queue_build(&pool, "mac-build", 2, &["macos"]).await;

        // The older Linux build must not block the macOS runner's queue.
        assert_eq!(
            next_build_id(&pool, "mac").await.as_deref(),
            Some("mac-build")
        );
        assert_eq!(
            next_build_id(&pool, "linux").await.as_deref(),
            Some("linux-build")
        );
        assert!(
            !claim_eligible_direct_runner_build(&pool, "linux-build", "mac", "runner:mac", "h")
                .await
                .unwrap()
        );
        assert!(
            claim_eligible_direct_runner_build(&pool, "linux-build", "linux", "runner:linux", "h")
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn build_needs_every_runs_on_label() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "b1", 1, &["macos", "gpu"]).await;
        assert_eq!(next_build_id(&pool, "mac").await, None);

        sqlx::query("UPDATE runners SET labels = ?1 WHERE id = 'mac'")
            .bind(r#"["arm64","gpu","macos"]"#)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(next_build_id(&pool, "mac").await.as_deref(), Some("b1"));
    }

    #[tokio::test]
    async fn builds_from_before_runs_on_match_any_runner() {
        let pool = pool().await;
        insert_runner(&pool, "linux", "linux").await;
        sqlx::query(
            "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, config_snapshot, queued_at, created_at, updated_at) \
             VALUES ('old', 'p1', 'pl1', 1, 'queued', 'manual', '{\"repository_id\":\"repo1\"}', 1, 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(next_build_id(&pool, "linux").await.as_deref(), Some("old"));
    }

    async fn limit_pipeline(pool: &sqlx::SqlitePool, pipeline_id: &str, max_concurrent: u32) {
        sqlx::query("UPDATE pipelines SET concurrency = ?1 WHERE id = ?2")
            .bind(
                serde_json::json!({ "cancel_previous": false, "max_concurrent": max_concurrent })
                    .to_string(),
            )
            .bind(pipeline_id)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn claim(pool: &sqlx::SqlitePool, runner_id: &str) -> Option<String> {
        let build_id = next_build_id(pool, runner_id).await?;
        let actor = format!("runner:{runner_id}");
        claim_eligible_direct_runner_build(pool, &build_id, runner_id, &actor, "h")
            .await
            .unwrap()
            .then_some(build_id)
    }

    #[tokio::test]
    async fn max_concurrent_holds_extra_builds_in_the_queue_in_order() {
        let pool = pool().await;
        insert_runner(&pool, "mac1", "macos").await;
        insert_runner(&pool, "mac2", "macos").await;
        limit_pipeline(&pool, "pl1", 1).await;
        queue_build(&pool, "b1", 1, &[]).await;
        queue_build(&pool, "b2", 2, &[]).await;
        queue_build(&pool, "b3", 3, &[]).await;

        assert_eq!(claim(&pool, "mac1").await.as_deref(), Some("b1"));
        // A free runner leaves the next build queued while the slot is taken.
        assert_eq!(claim(&pool, "mac2").await, None);
        assert_eq!(
            build_status(&pool, "b2").await,
            ("queued".to_string(), None)
        );
        // A claim that raced the first one is refused when it writes.
        assert!(
            !claim_eligible_direct_runner_build(&pool, "b2", "mac2", "runner:mac2", "h")
                .await
                .unwrap()
        );

        // Running still holds the slot; finishing frees it for the oldest build.
        set_build(&pool, "b1", "running", Some("mac1")).await;
        assert_eq!(claim(&pool, "mac2").await, None);
        set_build(&pool, "b1", "succeeded", Some("mac1")).await;
        assert_eq!(claim(&pool, "mac2").await.as_deref(), Some("b2"));
        assert_eq!(claim(&pool, "mac1").await, None);
    }

    #[tokio::test]
    async fn max_concurrent_two_takes_exactly_two_builds() {
        let pool = pool().await;
        for runner in ["mac1", "mac2", "mac3"] {
            insert_runner(&pool, runner, "macos").await;
        }
        limit_pipeline(&pool, "pl1", 2).await;
        queue_build(&pool, "b1", 1, &[]).await;
        queue_build(&pool, "b2", 2, &[]).await;
        queue_build(&pool, "b3", 3, &[]).await;

        assert_eq!(claim(&pool, "mac1").await.as_deref(), Some("b1"));
        assert_eq!(claim(&pool, "mac2").await.as_deref(), Some("b2"));
        assert_eq!(claim(&pool, "mac3").await, None);
        assert!(
            !claim_eligible_direct_runner_build(&pool, "b3", "mac3", "runner:mac3", "h")
                .await
                .unwrap()
        );
        assert_eq!(
            build_status(&pool, "b3").await,
            ("queued".to_string(), None)
        );
    }

    #[tokio::test]
    async fn an_assigned_build_holds_its_slot() {
        let pool = pool().await;
        insert_runner(&pool, "mac1", "macos").await;
        insert_runner(&pool, "mac2", "macos").await;
        limit_pipeline(&pool, "pl1", 1).await;
        queue_build(&pool, "b1", 1, &[]).await;
        queue_build(&pool, "b2", 2, &[]).await;
        set_build(&pool, "b1", "assigned", Some("mac1")).await;

        assert_eq!(claim(&pool, "mac2").await, None);
        set_build(&pool, "b1", "queued", None).await;
        assert_eq!(claim(&pool, "mac2").await.as_deref(), Some("b1"));
    }

    #[tokio::test]
    async fn the_slot_count_reads_the_active_builds_index() {
        let pool = pool().await;
        let plan: Vec<String> = sqlx::query(sqlx::AssertSqlSafe(format!(
            "EXPLAIN QUERY PLAN {NEXT_ELIGIBLE_BUILD_SQL}"
        )))
        .bind("mac")
        .fetch_all(&pool)
        .await
        .unwrap()
        .iter()
        .map(|row| row.get("detail"))
        .collect();
        assert!(
            plan.iter()
                .any(|detail| detail.contains("idx_builds_pipeline_active")),
            "{plan:#?}"
        );
    }

    #[tokio::test]
    async fn max_concurrent_counts_only_its_own_pipeline() {
        let pool = pool().await;
        sqlx::query(
            "INSERT INTO pipelines (id, project_id, name, created_at, updated_at) \
             VALUES ('pl2', 'p1', 'nightly', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        for runner in ["mac1", "mac2", "mac3"] {
            insert_runner(&pool, runner, "macos").await;
        }
        limit_pipeline(&pool, "pl1", 1).await;
        queue_build(&pool, "b1", 1, &[]).await;
        queue_build(&pool, "b2", 2, &[]).await;
        sqlx::query(
            "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, config_snapshot, queued_at, created_at, updated_at) \
             VALUES ('other', 'p1', 'pl2', 3, 'queued', 'manual', '{\"repository_id\":\"repo1\"}', 3, 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(claim(&pool, "mac1").await.as_deref(), Some("b1"));
        // The full pipeline's older build does not block the other pipeline.
        assert_eq!(claim(&pool, "mac2").await.as_deref(), Some("other"));
        assert_eq!(claim(&pool, "mac3").await, None);
    }

    #[tokio::test]
    async fn a_pipeline_without_max_concurrent_is_unlimited() {
        let pool = pool().await;
        insert_runner(&pool, "mac1", "macos").await;
        insert_runner(&pool, "mac2", "macos").await;
        sqlx::query("UPDATE pipelines SET concurrency = '{\"cancel_previous\":true,\"max_concurrent\":null}'")
            .execute(&pool)
            .await
            .unwrap();
        queue_build(&pool, "b1", 1, &[]).await;
        queue_build(&pool, "b2", 2, &[]).await;

        assert_eq!(claim(&pool, "mac1").await.as_deref(), Some("b1"));
        assert_eq!(claim(&pool, "mac2").await.as_deref(), Some("b2"));
    }

    fn metrics(disk_free_bytes: u64) -> RunnerMetrics {
        RunnerMetrics {
            cpu_percent: 10.0,
            memory_used_bytes: GIB,
            memory_total_bytes: 16 * GIB,
            disk_free_bytes,
            disk_total_bytes: 500 * GIB,
            cache_bytes: None,
            collected_at: None,
        }
    }

    async fn disk_incident(pool: &sqlx::SqlitePool) -> Option<(String, String)> {
        sqlx::query(
            "SELECT status, severity FROM operator_incidents WHERE deduplication_key = 'runner-disk:mac'",
        )
        .fetch_optional(pool)
        .await
        .unwrap()
        .map(|row| (row.get("status"), row.get("severity")))
    }

    #[tokio::test]
    async fn low_disk_opens_escalates_and_resolves_an_incident() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;

        let low = metrics(15 * GIB);
        record_disk_pressure(
            &pool,
            "mac",
            "mac",
            &low,
            runner_disk_pressure(low.disk_free_bytes),
        )
        .await
        .unwrap();
        assert_eq!(
            disk_incident(&pool).await,
            Some(("open".into(), "warning".into()))
        );
        let notified: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM operator_incident_notifications")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(notified, 1);

        let critical = metrics(5 * GIB);
        record_disk_pressure(
            &pool,
            "mac",
            "mac",
            &critical,
            runner_disk_pressure(critical.disk_free_bytes),
        )
        .await
        .unwrap();
        assert_eq!(
            disk_incident(&pool).await,
            Some(("open".into(), "critical".into()))
        );

        record_disk_pressure(&pool, "mac", "mac", &metrics(100 * GIB), None)
            .await
            .unwrap();
        assert_eq!(
            disk_incident(&pool).await,
            Some(("resolved".into(), "critical".into()))
        );
    }

    #[tokio::test]
    async fn purge_request_clears_only_once_the_runner_caught_up() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO runners (id, name, token_hash, status, capabilities, created_at, updated_at, cache_purge_requested_at) \
             VALUES ('r1', 'Mac Studio', 'hash', 'online', '{}', 0, 0, 100)",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(
            settle_cache_purge_request(&pool, "r1", None).await.unwrap(),
            Some(100)
        );
        assert_eq!(
            settle_cache_purge_request(&pool, "r1", Some(99))
                .await
                .unwrap(),
            Some(100)
        );
        assert_eq!(
            settle_cache_purge_request(&pool, "r1", Some(100))
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            settle_cache_purge_request(&pool, "r1", Some(100))
                .await
                .unwrap(),
            None
        );
    }

    async fn build_status(pool: &sqlx::SqlitePool, id: &str) -> (String, Option<String>) {
        let row = sqlx::query("SELECT status, runner_id FROM builds WHERE id = ?1")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap();
        (row.get("status"), row.get("runner_id"))
    }

    async fn last_event(pool: &sqlx::SqlitePool, id: &str) -> (String, String, Option<String>) {
        let row = sqlx::query(
            "SELECT from_status, to_status, reason FROM build_events \
             WHERE build_id = ?1 ORDER BY rowid DESC LIMIT 1",
        )
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap();
        (
            row.get("from_status"),
            row.get("to_status"),
            row.get("reason"),
        )
    }

    async fn set_build(pool: &sqlx::SqlitePool, id: &str, status: &str, runner: Option<&str>) {
        sqlx::query("UPDATE builds SET status = ?1, runner_id = ?2, updated_at = 0 WHERE id = ?3")
            .bind(status)
            .bind(runner)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_claim_assigns_the_build_in_one_step() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "b1", 1, &[]).await;

        assert!(
            claim_eligible_direct_runner_build(&pool, "b1", "mac", "runner:mac", "hash")
                .await
                .unwrap()
        );
        assert_eq!(
            build_status(&pool, "b1").await,
            ("assigned".to_string(), Some("mac".to_string()))
        );
        let hash: Option<String> =
            sqlx::query_scalar("SELECT signing_token_hash FROM builds WHERE id = 'b1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(hash.as_deref(), Some("hash"));
        let transitions: Vec<(String, String)> = sqlx::query_as(
            "SELECT from_status, to_status FROM build_events WHERE build_id = 'b1' ORDER BY rowid",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            transitions,
            [
                ("queued".to_string(), "scheduled".to_string()),
                ("scheduled".to_string(), "assigned".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn a_failed_assignment_leaves_the_build_queued() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "b1", 1, &[]).await;
        sqlx::query(
            "CREATE TRIGGER fail_assign BEFORE UPDATE OF status ON builds \
             WHEN NEW.status = 'assigned' BEGIN SELECT RAISE(ABORT, 'busy'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(
            claim_eligible_direct_runner_build(&pool, "b1", "mac", "runner:mac", "hash")
                .await
                .is_err()
        );
        assert_eq!(
            build_status(&pool, "b1").await,
            ("queued".to_string(), None)
        );
        let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM build_events")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(events, 0);

        sqlx::query("DROP TRIGGER fail_assign")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            claim_eligible_direct_runner_build(&pool, "b1", "mac", "runner:mac", "hash")
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn a_scheduled_build_left_by_an_interrupted_claim_is_requeued() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "b1", 1, &[]).await;
        set_build(&pool, "b1", "scheduled", None).await;

        assert!(
            crate::background::requeue_expired_claims(&pool, 59)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            crate::background::requeue_expired_claims(&pool, 61)
                .await
                .unwrap(),
            ["b1"]
        );
        assert_eq!(build_status(&pool, "b1").await.0, "queued");
        assert_eq!(
            last_event(&pool, "b1").await,
            (
                "scheduled".to_string(),
                "queued".to_string(),
                Some("runner claim was interrupted".to_string())
            )
        );
        assert_eq!(next_build_id(&pool, "mac").await.as_deref(), Some("b1"));
    }

    #[tokio::test]
    async fn a_restarted_runner_releases_the_builds_it_held() {
        let pool = pool().await;
        let scheduler = crate::scheduler::Scheduler::new(16);
        let mut events = scheduler.subscribe_events();
        insert_runner(&pool, "mac", "macos").await;
        insert_runner(&pool, "other", "macos").await;
        queue_build(&pool, "running", 1, &[]).await;
        queue_build(&pool, "assigned", 2, &[]).await;
        queue_build(&pool, "elsewhere", 3, &[]).await;
        set_build(&pool, "running", "running", Some("mac")).await;
        set_build(&pool, "assigned", "assigned", Some("mac")).await;
        set_build(&pool, "elsewhere", "running", Some("other")).await;

        let failed = release_runner_builds(&pool, &scheduler, "mac", "runner restarted")
            .await
            .unwrap();
        assert_eq!(failed, ["running"]);
        assert_eq!(
            build_status(&pool, "running").await,
            ("failed".to_string(), None)
        );
        assert_eq!(
            last_event(&pool, "running").await,
            (
                "running".to_string(),
                "failed".to_string(),
                Some("runner restarted".to_string())
            )
        );
        assert_eq!(
            build_status(&pool, "assigned").await,
            ("queued".to_string(), None)
        );
        assert_eq!(build_status(&pool, "elsewhere").await.0, "running");

        let event = events.try_recv().unwrap();
        assert_eq!(event.build_id, "running");
        assert_eq!(event.to_status, "failed");
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_claim_keeps_the_builds_the_runner_still_runs() {
        let pool = pool().await;
        let scheduler = crate::scheduler::Scheduler::new(16);
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "kept", 1, &[]).await;
        queue_build(&pool, "lost", 2, &[]).await;
        set_build(&pool, "kept", "running", Some("mac")).await;
        set_build(&pool, "lost", "running", Some("mac")).await;

        let failed = release_runner_builds_except(
            &pool,
            &scheduler,
            "mac",
            &["kept".to_string()],
            "runner lost it",
        )
        .await
        .unwrap();
        assert_eq!(failed, ["lost"]);
        assert_eq!(build_status(&pool, "kept").await.0, "running");
        assert_eq!(build_status(&pool, "lost").await.0, "failed");
    }

    #[tokio::test]
    async fn a_runner_takes_builds_up_to_its_concurrent_build_limit() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        for (id, number) in [("b1", 1), ("b2", 2), ("b3", 3)] {
            queue_build(&pool, id, number, &[]).await;
        }

        // The default limit is one build.
        assert_eq!(claim(&pool, "mac").await.as_deref(), Some("b1"));
        assert_eq!(next_build_id(&pool, "mac").await, None);
        assert!(
            !claim_eligible_direct_runner_build(&pool, "b2", "mac", "runner:mac", "h")
                .await
                .unwrap()
        );

        sqlx::query("UPDATE runners SET max_concurrent_builds = 2 WHERE id = 'mac'")
            .execute(&pool)
            .await
            .unwrap();
        set_build(&pool, "b1", "running", Some("mac")).await;
        assert_eq!(claim(&pool, "mac").await.as_deref(), Some("b2"));
        assert_eq!(next_build_id(&pool, "mac").await, None);

        // A finished build frees its slot.
        set_build(&pool, "b1", "succeeded", Some("mac")).await;
        assert_eq!(claim(&pool, "mac").await.as_deref(), Some("b3"));
    }

    #[tokio::test]
    async fn a_build_fails_once_its_runner_stops_heart_beating() {
        let pool = pool().await;
        let scheduler = crate::scheduler::Scheduler::new(16);
        insert_runner(&pool, "gone", "macos").await;
        insert_runner(&pool, "alive", "macos").await;
        queue_build(&pool, "b1", 1, &[]).await;
        queue_build(&pool, "b2", 2, &[]).await;
        set_build(&pool, "b1", "running", Some("gone")).await;
        set_build(&pool, "b2", "running", Some("alive")).await;
        sqlx::query("UPDATE runners SET last_heartbeat_at = 1000 WHERE id = 'gone'")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE runners SET last_heartbeat_at = 1290 WHERE id = 'alive'")
            .execute(&pool)
            .await
            .unwrap();

        assert!(
            crate::background::fail_builds_of_lost_runners(&pool, &scheduler, 1299)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            crate::background::fail_builds_of_lost_runners(&pool, &scheduler, 1301)
                .await
                .unwrap(),
            ["b1"]
        );
        assert_eq!(build_status(&pool, "b1").await.0, "failed");
        assert_eq!(
            last_event(&pool, "b1").await.2.as_deref(),
            Some("Lost contact with the runner: it stopped sending heartbeats")
        );
        assert_eq!(build_status(&pool, "b2").await.0, "running");
    }

    #[tokio::test]
    async fn the_files_size_budgets_are_kept_in_the_snapshot_with_the_result() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        let budgets = r#"[{"platform":"android","source":"targets.android.budgets","budget":{"mode":"fail","rules":[{"kind":"aab","max_bytes":10}]}}]"#;
        let snapshot = |pool: sqlx::SqlitePool, id: &'static str| async move {
            let raw: String =
                sqlx::query_scalar("SELECT config_snapshot FROM builds WHERE id = ?1")
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
            serde_json::from_str::<serde_json::Value>(&raw).unwrap()
        };
        for (id, number, sent) in [
            ("b1", 1, Some(budgets)),
            ("b2", 2, Some("[]")),
            ("b3", 3, None),
        ] {
            queue_build(&pool, id, number, &[]).await;
            set_build(&pool, id, "running", Some("mac")).await;
            // As a rerun would have copied it.
            sqlx::query(
                "UPDATE builds SET config_snapshot = json_set(config_snapshot, '$.file_size_budgets', json('[1]')) WHERE id = ?1 AND ?2",
            )
            .bind(id)
            .bind(id != "b1")
            .execute(&pool)
            .await
            .unwrap();
            transition_build_with_results(
                &pool,
                id,
                BuildStatus::Succeeded,
                Some("runner:mac"),
                None,
                Some(RunnerResults {
                    step_results: Some("[]"),
                    exit_code: Some(0),
                    file_size_budgets: sent,
                }),
            )
            .await
            .unwrap();
        }

        let b1 = snapshot(pool.clone(), "b1").await;
        assert_eq!(b1["file_size_budgets"][0]["budget"]["mode"], "fail");
        assert_eq!(b1["repository_id"], "repo1");
        // The file sets none now.
        assert!(
            snapshot(pool.clone(), "b2")
                .await
                .get("file_size_budgets")
                .is_none()
        );
        // A runner that sends nothing leaves the snapshot alone.
        assert_eq!(
            snapshot(pool.clone(), "b3").await["file_size_budgets"],
            serde_json::json!([1])
        );
    }

    #[test]
    fn runner_sent_budgets_are_checked_before_they_are_kept() {
        let sent: Vec<oore_contract::TargetSizeBudget> = serde_json::from_value(serde_json::json!([
            {"platform":"android","source":"targets.android.budgets\nforged line","budget":{"mode":"fail","rules":[{"kind":"aab","max_bytes":10}]}},
            {"platform":"android","source":"second","budget":{"mode":"fail","rules":[{"kind":"apk","max_bytes":10}]}},
            {"platform":"ios","source":"x".repeat(500),"budget":{"mode":"fail","rules":[{"kind":"ipa","max_bytes":0}]}},
        ]))
        .unwrap();
        let kept = super::checked_file_size_budgets("b1", &sent);
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].source, "targets.android.budgets forged line");
        assert_eq!(kept[0].budget.rules[0].max_bytes, Some(10));

        let long: Vec<oore_contract::TargetSizeBudget> =
            serde_json::from_value(serde_json::json!([
                {"platform":"ios","source":"y".repeat(500),"budget":{"mode":"warn","rules":[]}},
            ]))
            .unwrap();
        assert_eq!(
            super::checked_file_size_budgets("b1", &long)[0]
                .source
                .len(),
            128
        );

        let blank: Vec<oore_contract::TargetSizeBudget> =
            serde_json::from_value(serde_json::json!([
                {"platform":"ios","source":" \n\t ","budget":{"mode":"warn","rules":[]}},
            ]))
            .unwrap();
        assert_eq!(
            super::checked_file_size_budgets("b1", &blank)[0].source,
            ".oore.yaml"
        );
    }

    #[tokio::test]
    async fn a_status_change_rolls_back_when_its_event_cannot_be_recorded() {
        let pool = pool().await;
        insert_runner(&pool, "mac", "macos").await;
        queue_build(&pool, "b1", 1, &[]).await;
        set_build(&pool, "b1", "running", Some("mac")).await;
        sqlx::query(
            "CREATE TRIGGER fail_events BEFORE INSERT ON build_events \
             BEGIN SELECT RAISE(ABORT, 'busy'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let results = RunnerResults {
            step_results: Some("[]"),
            exit_code: Some(0),
            file_size_budgets: None,
        };
        let (status, _) = transition_build_with_results(
            &pool,
            "b1",
            BuildStatus::Succeeded,
            Some("runner:mac"),
            None,
            Some(results),
        )
        .await
        .unwrap_err();
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            build_status(&pool, "b1").await,
            ("running".to_string(), Some("mac".to_string()))
        );
        let exit_code: Option<i64> =
            sqlx::query_scalar("SELECT exit_code FROM builds WHERE id = 'b1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(exit_code, None);

        // Once the event can be written, the status and results land together.
        sqlx::query("DROP TRIGGER fail_events")
            .execute(&pool)
            .await
            .unwrap();
        let results = RunnerResults {
            step_results: Some("[]"),
            exit_code: Some(0),
            file_size_budgets: None,
        };
        let build = transition_build_with_results(
            &pool,
            "b1",
            BuildStatus::Succeeded,
            Some("runner:mac"),
            None,
            Some(results),
        )
        .await
        .unwrap();
        assert_eq!(build.status, "succeeded");
        assert_eq!(build.exit_code, Some(0));
    }
}
