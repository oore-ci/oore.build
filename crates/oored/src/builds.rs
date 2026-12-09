use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use oore_contract::{
    ApiError, ApprovalPolicy, Build, BuildApproval, BuildApprovalRequest, BuildApprovalResponse,
    BuildApprovalState, BuildChangelogPreviewResponse, BuildContext, BuildDetailResponse,
    BuildEvent, BuildPlatform, BuildReference, BuildReleaseOutcome, BuildStatus,
    CancelBuildResponse, ConcurrencyPolicy, CreateBuildRequest, CreateBuildResponse,
    DEFAULT_BUILD_TIMEOUT_MINUTES, ListBuildActorsResponse, ListBuildsResponse,
    PipelineExecutionConfig, RepositoryConfig, RerunBuildResponse, RunnerPolicyBlockReason,
    ScheduleTrigger, TriggerConfig, TriggerEvent, TriggerSpec, build_scheduling_labels,
};
use serde::Deserialize;
use sqlx::Row;
use tracing::{debug, error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::extractors::AuthUser;
use crate::project_rbac::{
    EffectiveProjectRole, ProjectPermission, check_project_permission, require_project_permission,
    resolve_effective_project_role,
};
use crate::store::write_audit_log;
use crate::util::{api_err, now_unix};

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;
const REDACTED_ENV_VALUE: &str = "[REDACTED]";

// ── Row conversion helpers ──────────────────────────────────────

pub(crate) fn row_to_build(row: &sqlx::sqlite::SqliteRow) -> Build {
    let config_snapshot_str: String = row.get("config_snapshot");
    let config_snapshot: serde_json::Value =
        serde_json::from_str(&config_snapshot_str).unwrap_or(serde_json::json!({}));

    let step_results_str: Option<String> = row.get("step_results");
    let step_results = step_results_str.and_then(|s| serde_json::from_str(&s).ok());
    let context = BuildContext {
        project_name: row.try_get("project_name").ok(),
        repository_id: row.try_get("repository_id").ok(),
        project_avatar_url: row.try_get("project_avatar_url").ok(),
        repository_full_name: row.try_get("repository_full_name").ok(),
        repository_provider: row.try_get("repository_provider").ok(),
        repository_host_url: row.try_get("repository_host_url").ok(),
        pipeline_name: row.try_get("pipeline_name").ok(),
        runner_name: row.try_get("runner_name").ok(),
    };
    let context = (context.project_name.is_some()
        || context.repository_id.is_some()
        || context.project_avatar_url.is_some()
        || context.repository_full_name.is_some()
        || context.repository_provider.is_some()
        || context.repository_host_url.is_some()
        || context.pipeline_name.is_some()
        || context.runner_name.is_some())
    .then_some(context);

    let approval = row
        .try_get::<Option<String>, _>("approval_state")
        .ok()
        .flatten()
        .and_then(|state| state.parse::<BuildApprovalState>().ok())
        .map(|state| BuildApproval {
            state,
            requested_at: row
                .try_get::<Option<i64>, _>("approval_requested_at")
                .ok()
                .flatten()
                .unwrap_or_default(),
            decided_by: row.try_get("approval_decided_by").ok().flatten(),
            decided_at: row.try_get("approval_decided_at").ok().flatten(),
            reason: row.try_get("approval_reason").ok().flatten(),
            can_decide: None,
        });

    let release_outcome = row
        .try_get::<Option<String>, _>("release_states")
        .ok()
        .flatten()
        .and_then(|states| BuildReleaseOutcome::from_state_list(&states));

    Build {
        release_outcome,
        id: row.get("id"),
        project_id: row.get("project_id"),
        pipeline_id: row.get("pipeline_id"),
        build_number: row.get("build_number"),
        status: row.get("status"),
        runner_policy_block_reason: row
            .try_get::<Option<String>, _>("runner_policy_block_reason")
            .ok()
            .flatten()
            .and_then(|reason| reason.parse::<RunnerPolicyBlockReason>().ok()),
        trigger_type: row.get("trigger_type"),
        trigger_actor: row.get("trigger_actor"),
        trigger_token_id: row.try_get("trigger_token_id").ok().flatten(),
        trigger_token_name: row.try_get("trigger_token_name").ok().flatten(),
        trigger_event: row.get("trigger_event"),
        trigger_ref: row.get("trigger_ref"),
        commit_sha: row.get("commit_sha"),
        branch: row.get("branch"),
        commit_title: row.try_get("commit_title").ok().flatten(),
        commit_author: row.try_get("commit_author").ok().flatten(),
        version_name: row.try_get("version_name").ok().flatten(),
        version_code: row.try_get("version_code").ok().flatten(),
        superseded_by: row
            .try_get::<Option<String>, _>("superseded_by_build_id")
            .ok()
            .flatten()
            .zip(
                row.try_get::<Option<i64>, _>("superseded_by_build_number")
                    .ok()
                    .flatten(),
            )
            .map(|(id, build_number)| BuildReference { id, build_number }),
        changelog: row.get("changelog"),
        store_notes: row.try_get("store_notes").ok().flatten(),
        source_build_id: row.get("source_build_id"),
        retry_steps: crate::step_retry::retry_steps_from_snapshot(&config_snapshot),
        approval,
        workflow: snapshot_workflow(&config_snapshot),
        rehearsal: snapshot_rehearsal(&config_snapshot),
        config_snapshot,
        runner_id: row.get("runner_id"),
        context,
        step_results,
        exit_code: row.get("exit_code"),
        queued_at: row.get("queued_at"),
        started_at: row.get("started_at"),
        finished_at: row.get("finished_at"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

fn row_to_redacted_build(row: &sqlx::sqlite::SqliteRow) -> Build {
    let mut build = row_to_build(row);
    if let Some(entries) = build
        .config_snapshot
        .pointer_mut("/ui_execution_config/env")
        .and_then(serde_json::Value::as_array_mut)
    {
        for entry in entries {
            if let Some(value) = entry.get_mut("value") {
                *value = serde_json::Value::String(REDACTED_ENV_VALUE.to_string());
            }
        }
    }
    build
}

async fn runner_policy_block_reason_for_project(
    pool: &sqlx::SqlitePool,
    project_id: &str,
) -> Result<Option<RunnerPolicyBlockReason>, (StatusCode, Json<ApiError>)> {
    let reason: Option<String> = sqlx::query_scalar(
        "SELECT CASE \
           WHEN COALESCE(pref.direct_macos_runner_paused, 0) = 1 THEN 'instance_paused' \
           WHEN r.id IS NULL THEN 'repository_unavailable' \
           ELSE NULL \
         END \
         FROM projects p \
         LEFT JOIN integration_repositories r ON r.id = p.repository_id \
         LEFT JOIN instance_preferences pref ON pref.id = 1 \
         WHERE p.id = ?1",
    )
    .bind(project_id)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        error!(error = %e, project_id = %project_id, "failed to derive runner policy status");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to derive runner policy status",
        )
    })?;

    Ok(reason.and_then(|value| value.parse().ok()))
}

fn row_to_build_event(row: &sqlx::sqlite::SqliteRow) -> BuildEvent {
    BuildEvent {
        id: row.get("id"),
        build_id: row.get("build_id"),
        from_status: row.get("from_status"),
        to_status: row.get("to_status"),
        actor: row.get("actor"),
        reason: row.get("reason"),
        created_at: row.get("created_at"),
    }
}

pub(crate) async fn fetch_build_events(
    pool: &sqlx::SqlitePool,
    build_id: &str,
) -> Result<Vec<BuildEvent>, (StatusCode, Json<ApiError>)> {
    let event_rows =
        sqlx::query("SELECT * FROM build_events WHERE build_id = ?1 ORDER BY created_at ASC")
            .bind(build_id)
            .fetch_all(pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to fetch build events");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to fetch build events",
                )
            })?;

    Ok(event_rows.iter().map(row_to_build_event).collect())
}

// ── Build state machine ─────────────────────────────────────────

/// Transition a build to a new status with optimistic locking.
///
/// Uses `WHERE status = ?` in the UPDATE to prevent concurrent transitions.
/// Returns the updated build or 409 Conflict if the transition is invalid.
pub async fn transition_build(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    target_status: BuildStatus,
    actor: Option<&str>,
    reason: Option<&str>,
) -> Result<Build, (StatusCode, Json<ApiError>)> {
    transition_build_with_results(pool, build_id, target_status, actor, reason, None).await
}

/// Step results and exit code a runner reports with a status change.
pub(crate) struct RunnerResults<'a> {
    pub step_results: Option<&'a str>,
    pub exit_code: Option<i32>,
    /// The size budgets the build's `.oore.yaml` sets, as a JSON array, once
    /// the runner planned the build. Stored in the config snapshot as
    /// `file_size_budgets`; an empty array removes it.
    pub file_size_budgets: Option<&'a str>,
}

/// [`transition_build`], also storing the runner's results. The status
/// change, its build event and the results commit together or not at all.
pub(crate) async fn transition_build_with_results(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    target_status: BuildStatus,
    actor: Option<&str>,
    reason: Option<&str>,
    results: Option<RunnerResults<'_>>,
) -> Result<Build, (StatusCode, Json<ApiError>)> {
    let store_error = |message: &'static str| {
        move |e: sqlx::Error| {
            error!(error = %e, build_id = %build_id, "{message}");
            api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", message)
        }
    };

    // Load current build
    let row = sqlx::query("SELECT * FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_optional(pool)
        .await
        .map_err(store_error("Failed to fetch build"))?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;

    let current_status_str: String = row.get("status");
    let current_status = current_status_str.parse::<BuildStatus>().map_err(|_| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "invalid_status",
            format!("Build has invalid status: {current_status_str}"),
        )
    })?;

    // Validate transition
    if !current_status.can_transition_to(target_status) {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_transition",
            format!(
                "Cannot transition from {} to {}",
                current_status, target_status
            ),
        ));
    }

    let now = now_unix();
    let target_str = target_status.to_string();

    // Set timing fields for specific transitions
    let started_at_update = if target_status == BuildStatus::Running {
        "started_at = ?4,"
    } else {
        ""
    };
    let finished_at_update = if target_status.is_terminal() && !current_status.is_terminal() {
        "finished_at = ?4,"
    } else {
        ""
    };
    let runner_revoke_update =
        if target_status.is_terminal() || target_status == BuildStatus::Queued {
            "runner_id = NULL, signing_token_hash = NULL,"
        } else {
            ""
        };

    // Optimistic locking: WHERE status = current_status
    let query = format!(
        "UPDATE builds SET status = ?1, {started_at_update} {finished_at_update} {runner_revoke_update} updated_at = ?4 \
         WHERE id = ?2 AND status = ?3"
    );

    // The UPDATE is the transaction's first statement, so SQLite takes the
    // write lock against the latest snapshot.
    let mut tx = pool
        .begin()
        .await
        .map_err(store_error("Failed to update build"))?;
    let result = sqlx::query(sqlx::AssertSqlSafe(query))
        .bind(&target_str)
        .bind(build_id)
        .bind(&current_status_str)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(store_error("Failed to update build"))?;

    if result.rows_affected() == 0 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "concurrent_modification",
            "Build status was modified concurrently",
        ));
    }

    if let Some(results) = results {
        sqlx::query("UPDATE builds SET step_results = ?1, exit_code = ?2 WHERE id = ?3")
            .bind(results.step_results)
            .bind(results.exit_code)
            .bind(build_id)
            .execute(&mut *tx)
            .await
            .map_err(store_error("Failed to persist step results"))?;
        if let Some(budgets) = results.file_size_budgets {
            sqlx::query(
                "UPDATE builds SET config_snapshot = CASE \
                     WHEN json_array_length(?1) > 0 \
                     THEN json_set(config_snapshot, '$.file_size_budgets', json(?1)) \
                     ELSE json_remove(config_snapshot, '$.file_size_budgets') END \
                 WHERE id = ?2 AND json_valid(config_snapshot)",
            )
            .bind(budgets)
            .bind(build_id)
            .execute(&mut *tx)
            .await
            .map_err(store_error("Failed to persist size budgets"))?;
        }
    }

    // Insert build event
    let event_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO build_events (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&event_id)
    .bind(build_id)
    .bind(&current_status_str)
    .bind(&target_str)
    .bind(actor)
    .bind(reason)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(store_error("Failed to record build event"))?;

    // Reload build
    let updated_row = sqlx::query("SELECT * FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(store_error("Failed to reload build"))?;

    tx.commit()
        .await
        .map_err(store_error("Failed to update build"))?;

    Ok(row_to_build(&updated_row))
}

/// Create a config snapshot capturing pipeline config at build creation time.
#[allow(clippy::too_many_arguments)]
fn create_config_snapshot(
    pipeline_config_path: &str,
    ui_execution_config: &PipelineExecutionConfig,
    timeout_minutes: u32,
    trigger_type: &str,
    commit_sha: Option<&str>,
    branch: Option<&str>,
    source: (&str, &str),
) -> serde_json::Value {
    let (repository_id, repo_url) = source;
    let ui_execution_config_json =
        serde_json::to_value(ui_execution_config).unwrap_or_else(|_| serde_json::json!({}));
    serde_json::json!({
        "snapshot_version": 2,
        "config_resolution_policy": "file_first_ui_fallback",
        "config_path": pipeline_config_path,
        // Runners before the config path was always explicit try
        // `.oore.yaml` then `.oore.yml` only when this is false.
        "config_path_explicit": pipeline_config_path.trim() != ".oore.yaml",
        "ui_execution_config": ui_execution_config_json,
        "artifact_patterns": ui_execution_config.artifact_patterns,
        "runs_on": build_scheduling_labels(ui_execution_config),
        "trigger_type": trigger_type,
        "timeout_secs": i64::from(timeout_minutes) * 60,
        "commit_sha": commit_sha,
        "branch": branch,
        "repo_url": repo_url,
        "repository_id": repository_id,
        "captured_at": now_unix(),
    })
}

/// Record the pipeline's v2 workflow, which the runner plans. Pipelines
/// without one keep the snapshot they always had.
fn set_snapshot_workflow_name(snapshot: &mut serde_json::Value, workflow: Option<&str>) {
    if let Some(workflow) = workflow {
        snapshot["workflow"] = serde_json::json!(workflow);
    }
}

/// Whether a build is a release rehearsal, as its snapshot records it.
pub(crate) fn snapshot_rehearsal(snapshot: &serde_json::Value) -> bool {
    snapshot
        .get("rehearsal")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// The workflow a build plans, as its snapshot records it.
fn snapshot_workflow(snapshot: &serde_json::Value) -> Option<String> {
    snapshot
        .get("workflow")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
}

fn validate_selected_platforms(
    requested: Option<Vec<BuildPlatform>>,
    configured: &[BuildPlatform],
) -> Result<Option<Vec<BuildPlatform>>, (StatusCode, Json<ApiError>)> {
    let Some(requested) = requested else {
        return Ok(None);
    };
    if requested.is_empty() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Select at least one platform for this build.",
        ));
    }

    let mut selected = Vec::with_capacity(requested.len());
    for platform in configured {
        if requested.contains(platform) {
            selected.push(platform.clone());
        }
    }
    let has_duplicate = requested
        .iter()
        .enumerate()
        .any(|(index, platform)| requested[..index].contains(platform));
    if has_duplicate || selected.len() != requested.len() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Selected platforms must be unique and configured on this pipeline.",
        ));
    }

    Ok(Some(selected))
}

fn parse_execution_config(raw: &str) -> PipelineExecutionConfig {
    serde_json::from_str(raw).unwrap_or_else(|_| PipelineExecutionConfig::default())
}

/// Timeout and approval policy from a `pipelines` row.
fn pipeline_gates(row: &sqlx::sqlite::SqliteRow) -> (u32, ApprovalPolicy) {
    let timeout_minutes = row
        .try_get::<i64, _>("timeout_minutes")
        .ok()
        .and_then(|minutes| u32::try_from(minutes).ok())
        .filter(|minutes| *minutes > 0)
        .unwrap_or(DEFAULT_BUILD_TIMEOUT_MINUTES);
    let approval = row
        .try_get::<String, _>("approval_policy")
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    (timeout_minutes, approval)
}

fn pending_approval(approval_required: bool, now: i64) -> Option<BuildApproval> {
    approval_required.then_some(BuildApproval {
        state: BuildApprovalState::Pending,
        requested_at: now,
        decided_by: None,
        decided_at: None,
        reason: None,
        can_decide: None,
    })
}

fn initial_event_reason(reason: &str, approval_required: bool) -> String {
    if approval_required {
        format!("{reason}; waiting for approval")
    } else {
        reason.to_string()
    }
}

/// Audit and notify that a new build is waiting for approval.
async fn announce_pending_approval(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    build_id: &str,
    actor_user_id: Option<&str>,
) {
    let details = serde_json::json!({ "build_id": build_id }).to_string();
    let _ = write_audit_log(
        pool,
        actor_user_id,
        "build_approval_requested",
        "build",
        Some(build_id),
        Some(&details),
    )
    .await;
    let pool = pool.clone();
    let encryption_key = encryption_key.to_vec();
    let build_id = build_id.to_string();
    tokio::spawn(async move {
        if let Err(error) = crate::notification_dispatch::dispatch_build_approval_needed(
            &pool,
            &encryption_key,
            &build_id,
        )
        .await
        {
            error!(%error, %build_id, "approval notification dispatch error");
        }
    });
}

/// Clone URL of a linked repository, or `None` when it cannot be resolved.
async fn resolve_repository_clone_url(
    pool: &sqlx::SqlitePool,
    repository_id: &str,
) -> Result<Option<String>, (StatusCode, Json<ApiError>)> {
    let repo_url: Option<String> = sqlx::query_scalar(
        "SELECT CASE \
            WHEN i.provider = 'local_git' THEN r.html_url \
            ELSE i.host_url || '/' || r.full_name || '.git' \
         END \
         FROM integration_repositories r \
         JOIN integration_installations inst ON inst.id = r.installation_id \
         JOIN integrations i ON i.id = inst.integration_id \
         WHERE r.id = ?1",
    )
    .bind(repository_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, repository_id = %repository_id, "failed to resolve repository URL");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to resolve project source",
        )
    })?;
    Ok(repo_url
        .map(|raw| raw.trim().to_string())
        .filter(|raw| !raw.is_empty()))
}

fn normalize_optional(value: Option<String>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

async fn fetch_build_number(
    pool: &sqlx::SqlitePool,
    build_id: &str,
) -> Result<i64, (StatusCode, Json<ApiError>)> {
    sqlx::query_scalar("SELECT build_number FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, build_id = %build_id, "failed to fetch build number");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build number",
            )
        })
}

// ── Build insert with retry ──────────────────────────────────────

/// Maximum number of retry attempts for build inserts.
///
/// Concurrent webhook bursts can cause both SQLITE_BUSY and UNIQUE violations
/// on the atomic `build_number` subquery, so we allow enough retries to absorb
/// realistic burst sizes (up to ~10 concurrent inserts per project).
const BUILD_INSERT_MAX_RETRIES: u32 = 10;

/// Insert a build row with retry on SQLITE_BUSY or UNIQUE constraint violations.
///
/// Retries up to `BUILD_INSERT_MAX_RETRIES` times with exponential backoff.
async fn insert_build_with_retry(
    pool: &sqlx::SqlitePool,
    binds: &BuildInsertBinds<'_>,
) -> Result<bool, (StatusCode, Json<ApiError>)> {
    for attempt in 1..=BUILD_INSERT_MAX_RETRIES {
        match execute_build_insert(pool, "", binds).await {
            Ok(inserted) => return Ok(inserted),
            Err(e) => {
                let is_retryable = is_sqlite_busy(&e) || is_sqlite_unique_violation(&e);
                if is_retryable && attempt < BUILD_INSERT_MAX_RETRIES {
                    warn!(attempt = attempt, error = %e, "retryable SQLite error on build insert, retrying");
                    tokio::time::sleep(std::time::Duration::from_millis(10 * attempt as u64)).await;
                    continue;
                }
                error!(error = %e, "failed to create build after {} attempts", attempt);
                return Err(api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to create build",
                ));
            }
        }
    }
    unreachable!()
}

/// Check if an sqlx error is SQLITE_BUSY (error code 5).
fn is_sqlite_busy(e: &sqlx::Error) -> bool {
    if let sqlx::Error::Database(db_err) = e
        && let Some(code) = db_err.code()
    {
        return code.as_ref() == "5";
    }
    false
}

/// Check if an sqlx error is SQLITE_CONSTRAINT_UNIQUE (error code 2067).
fn is_sqlite_unique_violation(e: &sqlx::Error) -> bool {
    if let sqlx::Error::Database(db_err) = e
        && let Some(code) = db_err.code()
    {
        return code.as_ref() == "2067";
    }
    false
}

/// Bind values for build INSERT statements.
struct BuildInsertBinds<'a> {
    build_id: &'a str,
    project_id: &'a str,
    pipeline_id: &'a str,
    actor: Option<&'a str>,
    event_type: Option<&'a str>,
    trigger_ref: Option<&'a str>,
    commit_sha: Option<&'a str>,
    branch: Option<&'a str>,
    changelog: Option<&'a str>,
    config_snapshot: &'a str,
    webhook_id: Option<&'a str>,
    now: i64,
    trigger_type: &'a str,
    source_build_id: Option<&'a str>,
    cancel_previous: bool,
    /// Hold the build for a maintainer's approval before runners see it.
    approval_required: bool,
}

async fn execute_build_insert(
    pool: &sqlx::SqlitePool,
    _query: &str,
    b: &BuildInsertBinds<'_>,
) -> Result<bool, sqlx::Error> {
    let token_grant = crate::session::current_grant();
    let mut tx = pool.begin().await?;
    let result = sqlx::query(
        "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, \
         trigger_type, trigger_actor, trigger_event, trigger_ref, commit_sha, branch, \
         changelog, config_snapshot, webhook_id, source_build_id, queued_at, created_at, updated_at, \
         approval_state, approval_requested_at, trigger_token_id, trigger_token_name) \
         SELECT ?1, ?2, ?3, \
                (SELECT COALESCE(MAX(build_number), 0) + 1 FROM builds WHERE project_id = ?2), \
                'queued', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?14, \
                CASE WHEN ?15 THEN 'pending' END, CASE WHEN ?15 THEN ?14 END, ?16, ?17 \
         WHERE EXISTS ( \
           SELECT 1 FROM projects p \
           JOIN integration_repositories r ON r.id = p.repository_id \
           WHERE p.id = ?2 \
             AND p.repository_id = json_extract(?11, '$.repository_id') \
         ) \
         AND NOT EXISTS ( \
           SELECT 1 FROM builds other, json_each(other.config_snapshot, '$.retry_steps') step \
           WHERE other.source_build_id = ?13 \
             AND other.status NOT IN ('succeeded', 'failed', 'canceled', 'timed_out', 'expired') \
             AND step.value IN (SELECT value FROM json_each(?11, '$.retry_steps')) \
         )",
    )
    .bind(b.build_id)
    .bind(b.project_id)
    .bind(b.pipeline_id)
    .bind(b.trigger_type)
    .bind(b.actor)
    .bind(b.event_type)
    .bind(b.trigger_ref)
    .bind(b.commit_sha)
    .bind(b.branch)
    .bind(b.changelog)
    .bind(b.config_snapshot)
    .bind(b.webhook_id)
    .bind(b.source_build_id)
    .bind(b.now)
    .bind(b.approval_required)
    // The API token the request signed in with, when it used one.
    .bind(token_grant.as_ref().map(|g| g.id.clone()))
    .bind(token_grant.as_ref().map(|g| g.name.clone()))
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        tx.rollback().await?;
        return Ok(false);
    }

    if let Some(webhook_id) = b.webhook_id {
        let claim = sqlx::query(
            "INSERT INTO webhook_build_claims (webhook_id, pipeline_id, workflow, build_id) \
             VALUES (?1, ?2, COALESCE(json_extract(?4, '$.workflow'), ''), ?3) \
             ON CONFLICT(webhook_id, pipeline_id, workflow) DO NOTHING",
        )
        .bind(webhook_id)
        .bind(b.pipeline_id)
        .bind(b.build_id)
        .bind(b.config_snapshot)
        .execute(&mut *tx)
        .await?;
        if claim.rows_affected() != 1 {
            tx.rollback().await?;
            return Ok(false);
        }
    }

    if b.cancel_previous
        && let Some(branch) = b.branch.filter(|value| !value.is_empty())
    {
        let canceled = sqlx::query(
            "INSERT INTO build_events \
             (id, build_id, from_status, to_status, actor, reason, created_at) \
             SELECT lower(hex(randomblob(16))), id, status, 'canceled', ?1, \
                    'superseded by new build', ?2 \
             FROM builds \
             WHERE pipeline_id = ?3 AND branch = ?4 AND id != ?5 \
               AND build_number < (SELECT build_number FROM builds WHERE id = ?5) \
               AND json_extract(config_snapshot, '$.repository_id') = \
                   json_extract(?6, '$.repository_id') \
               AND status NOT IN ('succeeded', 'failed', 'canceled', 'timed_out', 'expired')",
        )
        .bind(b.actor)
        .bind(b.now)
        .bind(b.pipeline_id)
        .bind(branch)
        .bind(b.build_id)
        .bind(b.config_snapshot)
        .execute(&mut *tx)
        .await?
        .rows_affected();

        sqlx::query(
            "UPDATE builds \
             SET status = 'canceled', runner_id = NULL, signing_token_hash = NULL, \
                 finished_at = ?1, updated_at = ?1, superseded_by_build_id = ?4, \
                 superseded_by_build_number = (SELECT build_number FROM builds WHERE id = ?4) \
             WHERE pipeline_id = ?2 AND branch = ?3 AND id != ?4 \
               AND build_number < (SELECT build_number FROM builds WHERE id = ?4) \
               AND json_extract(config_snapshot, '$.repository_id') = \
                   json_extract(?5, '$.repository_id') \
               AND status NOT IN ('succeeded', 'failed', 'canceled', 'timed_out', 'expired')",
        )
        .bind(b.now)
        .bind(b.pipeline_id)
        .bind(branch)
        .bind(b.build_id)
        .bind(b.config_snapshot)
        .execute(&mut *tx)
        .await?;

        if canceled > 0 {
            info!(canceled, build_id = %b.build_id, "auto-canceled source-matched superseded builds");
        }
    }

    tx.commit().await?;
    Ok(true)
}

// ── Query parameters ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ListBuildsQuery {
    pub project_id: Option<String>,
    pub pipeline_id: Option<String>,
    pub status: Option<String>,
    pub branch: Option<String>,
    /// Exact `.oore.yaml` version 2 workflow name.
    pub workflow: Option<String>,
    /// Comma-separated trigger kinds: `manual`, `api`, `schedule`, or a
    /// webhook event (`push`, `pull_request`, `tag_push`).
    pub trigger: Option<String>,
    /// Exact `trigger_actor`.
    pub actor: Option<String>,
    /// The full commit SHA, or a prefix of at least 7 hex characters.
    pub commit_sha: Option<String>,
    /// Builds the caller started or of apps the caller pinned.
    pub mine: Option<bool>,
    /// Unix seconds; builds created at or after this time.
    pub created_after: Option<i64>,
    /// Unix seconds; builds created before this time.
    pub created_before: Option<i64>,
    /// Free-text search across build number, branch, commit, pipeline and
    /// project.
    pub q: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub sort: Option<String>,
    pub direction: Option<String>,
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// The `q` filter for `GET /v1/builds`. A number (with or without `#`)
/// matches the build number; any text matches part of the branch, the start
/// of the commit, or part of the pipeline or project name, ignoring case.
/// Names come from subqueries so the count query needs no joins.
fn build_search_condition(query: &str, bind_values: &mut Vec<String>) -> String {
    let needle = query.trim();
    bind_values.push(format!("%{}%", escape_like(&needle.to_lowercase())));
    let contains = bind_values.len();
    bind_values.push(format!("{}%", escape_like(&needle.to_lowercase())));
    let prefix = bind_values.len();
    let mut clauses = vec![
        format!("lower(COALESCE(builds.branch, '')) LIKE ?{contains} ESCAPE '\\'"),
        format!("lower(COALESCE(builds.commit_sha, '')) LIKE ?{prefix} ESCAPE '\\'"),
        format!(
            "EXISTS (SELECT 1 FROM pipelines sp WHERE sp.id = builds.pipeline_id \
             AND lower(sp.name) LIKE ?{contains} ESCAPE '\\')"
        ),
        format!(
            "EXISTS (SELECT 1 FROM projects sproj WHERE sproj.id = builds.project_id \
             AND lower(sproj.name) LIKE ?{contains} ESCAPE '\\')"
        ),
    ];
    let number = needle.trim_prefix('#');
    if number.bytes().all(|b| b.is_ascii_digit())
        && let Ok(number) = number.parse::<u64>()
    {
        bind_values.push(number.to_string());
        clauses.push(format!(
            "CAST(builds.build_number AS TEXT) = ?{}",
            bind_values.len()
        ));
    }
    format!("({})", clauses.join(" OR "))
}

/// Trigger kinds `GET /v1/builds?trigger=` accepts. `manual`, `api` and
/// `schedule` are trigger types; the rest are webhook events.
const TRIGGER_TYPE_FILTERS: &[&str] = &["manual", "api", "schedule"];
const TRIGGER_EVENT_FILTERS: &[&str] = &["push", "pull_request", "tag_push"];

/// The `trigger_event` values each event filter matches. Webhook builds store
/// the provider's event name: GitHub's `push`/`pull_request`, GitLab's
/// `Push Hook`/`Merge Request Hook`, and `tag_push` for any tag push.
fn trigger_event_aliases(event: &str) -> &'static [&'static str] {
    match event {
        "push" => &["push", "Push Hook"],
        "pull_request" => &["pull_request", "Merge Request Hook"],
        "tag_push" => &["tag_push", "Tag Push Hook"],
        _ => &[],
    }
}
const MAX_ACTOR_FILTER_CHARS: usize = 320;

type ApiErr = (StatusCode, Json<ApiError>);

fn invalid_input(message: &str) -> ApiErr {
    api_err(StatusCode::BAD_REQUEST, "invalid_input", message)
}

/// Restricts builds to projects `viewer` belongs to. `None` sees every build
/// (owners and admins).
fn push_viewer_scope(viewer: Option<&str>, conditions: &mut Vec<String>, binds: &mut Vec<String>) {
    if let Some(user_id) = viewer {
        binds.push(user_id.to_string());
        conditions.push(format!(
            "EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = builds.project_id AND pm.user_id = ?{})",
            binds.len()
        ));
    }
}

/// Splits a comma-separated filter into sorted, unique, non-empty values.
fn split_filter_values(raw: &str) -> Vec<&str> {
    let mut values = raw
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>();
    values.sort_unstable();
    values.dedup();
    values
}

fn placeholders(values: &[&str], binds: &mut Vec<String>) -> String {
    values
        .iter()
        .map(|value| {
            binds.push((*value).to_string());
            format!("?{}", binds.len())
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Builds `user_id` started (manual and API builds carry their email) or of
/// apps they pinned.
fn push_mine_scope(
    user_id: &str,
    email: &str,
    conditions: &mut Vec<String>,
    binds: &mut Vec<String>,
) {
    binds.push(email.to_string());
    let email_index = binds.len();
    binds.push(user_id.to_string());
    let user_index = binds.len();
    conditions.push(format!(
        "(builds.trigger_actor = ?{email_index} OR builds.project_id IN \
         (SELECT project_id FROM user_favorite_projects WHERE user_id = ?{user_index}))"
    ));
}

/// WHERE conditions and their bind values for `GET /v1/builds`, scoped to
/// what `viewer` may see. Every filter reads `builds` columns only so the
/// count query needs no joins.
fn build_list_conditions(
    params: &ListBuildsQuery,
    viewer: Option<&str>,
) -> Result<(Vec<String>, Vec<String>), ApiErr> {
    let mut conditions = Vec::new();
    let mut bind_values: Vec<String> = Vec::new();

    push_viewer_scope(viewer, &mut conditions, &mut bind_values);
    // An API token limited to chosen apps lists only their builds.
    if let Some(limit) = crate::session::current_project_limit_sql("builds.project_id") {
        conditions.push(limit);
    }
    if let Some(ref project_id) = params.project_id {
        bind_values.push(project_id.clone());
        conditions.push(format!("builds.project_id = ?{}", bind_values.len()));
    }
    if let Some(ref pipeline_id) = params.pipeline_id {
        bind_values.push(pipeline_id.clone());
        conditions.push(format!("builds.pipeline_id = ?{}", bind_values.len()));
    }
    if let Some(ref status) = params.status {
        let values = split_filter_values(status);
        if values.len() > 9 {
            return Err(invalid_input(
                "status accepts at most 9 comma-separated values",
            ));
        }
        if values.is_empty() {
            conditions.push("1 = 0".to_string());
        } else {
            conditions.push(format!(
                "builds.status IN ({})",
                placeholders(&values, &mut bind_values)
            ));
        }
    }
    if let Some(ref branch) = params.branch {
        bind_values.push(branch.clone());
        conditions.push(format!("builds.branch = ?{}", bind_values.len()));
    }
    if let Some(ref commit_sha) = params.commit_sha {
        let sha = commit_sha.trim().to_ascii_lowercase();
        if sha.len() < 7 || sha.len() > 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(invalid_input(
                "commit_sha must be 7 to 64 hexadecimal characters",
            ));
        }
        bind_values.push(format!("{sha}%"));
        conditions.push(format!(
            "lower(builds.commit_sha) LIKE ?{}",
            bind_values.len()
        ));
    }
    if let Some(ref workflow) = params.workflow {
        bind_values.push(workflow.clone());
        conditions.push(format!(
            "json_extract(builds.config_snapshot, '$.workflow') = ?{}",
            bind_values.len()
        ));
    }
    if let Some(ref trigger) = params.trigger {
        let values = split_filter_values(trigger);
        if let Some(unknown) = values.iter().find(|value| {
            !TRIGGER_TYPE_FILTERS.contains(value) && !TRIGGER_EVENT_FILTERS.contains(value)
        }) {
            return Err(invalid_input(&format!(
                "unknown trigger '{unknown}'; use manual, api, schedule, push, pull_request, or tag_push"
            )));
        }
        let (types, events): (Vec<&str>, Vec<&str>) = values
            .into_iter()
            .partition(|value| TRIGGER_TYPE_FILTERS.contains(value));
        let mut clauses = Vec::new();
        if !types.is_empty() {
            clauses.push(format!(
                "builds.trigger_type IN ({})",
                placeholders(&types, &mut bind_values)
            ));
        }
        if !events.is_empty() {
            let stored = events
                .iter()
                .flat_map(|event| trigger_event_aliases(event).iter().copied())
                .collect::<Vec<_>>();
            clauses.push(format!(
                "(builds.trigger_type = 'webhook' AND builds.trigger_event IN ({}))",
                placeholders(&stored, &mut bind_values)
            ));
        }
        conditions.push(if clauses.is_empty() {
            "1 = 0".to_string()
        } else {
            format!("({})", clauses.join(" OR "))
        });
    }
    if let Some(actor) = normalize_optional(params.actor.clone()) {
        if actor.chars().count() > MAX_ACTOR_FILTER_CHARS {
            return Err(invalid_input("actor must be at most 320 characters"));
        }
        bind_values.push(actor);
        conditions.push(format!("builds.trigger_actor = ?{}", bind_values.len()));
    }
    for (value, name) in [
        (params.created_after, "created_after"),
        (params.created_before, "created_before"),
    ] {
        if value.is_some_and(|seconds| seconds < 0) {
            return Err(invalid_input(&format!("{name} must not be negative")));
        }
    }
    if let (Some(after), Some(before)) = (params.created_after, params.created_before)
        && after >= before
    {
        return Err(invalid_input(
            "created_after must be earlier than created_before",
        ));
    }
    if let Some(after) = params.created_after {
        bind_values.push(after.to_string());
        conditions.push(format!(
            "builds.created_at >= CAST(?{} AS INTEGER)",
            bind_values.len()
        ));
    }
    if let Some(before) = params.created_before {
        bind_values.push(before.to_string());
        conditions.push(format!(
            "builds.created_at < CAST(?{} AS INTEGER)",
            bind_values.len()
        ));
    }
    if let Some(q) = normalize_optional(params.q.clone()) {
        if q.chars().count() > 200 {
            return Err(invalid_input("q must be at most 200 characters"));
        }
        conditions.push(build_search_condition(&q, &mut bind_values));
    }

    Ok((conditions, bind_values))
}

fn where_sql(conditions: &[String]) -> String {
    if conditions.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conditions.join(" AND "))
    }
}

/// The `GET /v1/builds` page query: `bind_count` filter values, then the
/// limit and offset.
fn build_list_query(where_clause: &str, order_by: &str, bind_count: usize) -> String {
    format!(
        "SELECT builds.*, projects.name AS project_name, integration_repositories.id AS repository_id, integration_repositories.avatar_url AS project_avatar_url, \
         integration_repositories.full_name AS repository_full_name, integrations.provider AS repository_provider, \
         integrations.host_url AS repository_host_url, pipelines.name AS pipeline_name, runners.name AS runner_name, \
         CASE \
           WHEN builds.status != 'queued' THEN NULL \
           WHEN integration_repositories.id IS NULL \
             OR json_extract(builds.config_snapshot, '$.repository_id') IS NULL \
             OR json_extract(builds.config_snapshot, '$.repository_id') != projects.repository_id \
             THEN 'repository_unavailable' \
           WHEN COALESCE(instance_preferences.direct_macos_runner_paused, 0) = 1 THEN 'instance_paused' \
           ELSE NULL \
         END AS runner_policy_block_reason, \
         (SELECT GROUP_CONCAT(r.state) FROM releases r WHERE r.build_id = builds.id) AS release_states \
         FROM builds \
         LEFT JOIN projects ON projects.id = builds.project_id \
         LEFT JOIN integration_repositories ON integration_repositories.id = projects.repository_id \
         LEFT JOIN integration_installations ON integration_installations.id = integration_repositories.installation_id \
         LEFT JOIN integrations ON integrations.id = integration_installations.integration_id \
         LEFT JOIN instance_preferences ON instance_preferences.id = 1 \
         LEFT JOIN pipelines ON pipelines.id = builds.pipeline_id \
         LEFT JOIN runners ON runners.id = COALESCE(builds.runner_id, CASE WHEN builds.status != 'queued' THEN builds.ran_on_runner_id END) \
         {where_clause} ORDER BY {order_by} LIMIT ?{} OFFSET ?{}",
        bind_count + 1,
        bind_count + 2
    )
}

fn build_order_clause(
    sort: Option<&str>,
    direction: Option<&str>,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    let column = match sort.unwrap_or("created_at") {
        "created_at" => "builds.created_at",
        "status" => "builds.status COLLATE NOCASE",
        "project_name" => "projects.name COLLATE NOCASE",
        "pipeline_name" => "pipelines.name COLLATE NOCASE",
        "branch" => "builds.branch COLLATE NOCASE",
        _ => {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "sort must be created_at, status, project_name, pipeline_name, or branch",
            ));
        }
    };
    let direction = match direction.unwrap_or("desc") {
        "asc" => "ASC",
        "desc" => "DESC",
        _ => {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "direction must be asc or desc",
            ));
        }
    };

    Ok(format!("{column} {direction}, builds.id {direction}"))
}

#[derive(Debug, Deserialize)]
pub struct BuildChangelogPreviewQuery {
    pub pipeline_id: String,
    pub branch: Option<String>,
    pub commit_sha: Option<String>,
}

fn escape_markdown_inline(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('*', "\\*")
        .replace('_', "\\_")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace('<', "\\<")
        .replace('>', "\\>")
}

pub(crate) fn changelog_markdown(commits: Vec<crate::integrations::CommitSummary>) -> String {
    let mut markdown = String::new();
    let total = commits.len();
    for (index, commit) in commits.into_iter().enumerate() {
        let title = commit
            .title
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let author = commit
            .author
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if title.is_empty() {
            continue;
        }
        let line = format!(
            "- {} — {}\n",
            escape_markdown_inline(&title),
            escape_markdown_inline(&author)
        );
        if markdown.len() + line.len() > 3_900 {
            let remaining = total.saturating_sub(index);
            markdown.push_str(&format!("- …and {remaining} more changes\n"));
            break;
        }
        markdown.push_str(&line);
    }
    markdown.trim_end().to_string()
}

// ── Handlers ────────────────────────────────────────────────────

/// Release notes written for a build's store uploads. Saved after the
/// insert: the runner reads them only when it reaches the publish step.
async fn save_store_notes(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    notes: &str,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    sqlx::query("UPDATE builds SET store_notes = ?1 WHERE id = ?2")
        .bind(notes)
        .bind(build_id)
        .execute(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to save build release notes");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to save the release notes",
            )
        })?;
    Ok(())
}

/// `GET /v1/projects/{project_id}/builds/changelog-preview` — draft release notes.
pub async fn preview_build_changelog(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(project_id): Path<String>,
    Query(params): Query<BuildChangelogPreviewQuery>,
) -> ApiResult<BuildChangelogPreviewResponse> {
    let pool = state.db.clone();
    let effective = resolve_effective_project_role(
        &pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, ProjectPermission::TriggerBuild)?;

    let project = sqlx::query("SELECT repository_id, default_branch FROM projects WHERE id = ?1")
        .bind(&project_id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch project for changelog preview");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch project",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Project not found"))?;
    let repository_id: Option<String> = project.get("repository_id");
    let repository_id = repository_id.ok_or_else(|| {
        api_err(
            StatusCode::CONFLICT,
            "source_not_configured",
            "Project is not linked to a source repository",
        )
    })?;
    let pipeline_exists: bool =
        sqlx::query_scalar("SELECT COUNT(*) > 0 FROM pipelines WHERE id = ?1 AND project_id = ?2")
            .bind(&params.pipeline_id)
            .bind(&project_id)
            .fetch_one(&pool)
            .await
            .unwrap_or(false);
    if !pipeline_exists {
        return Err(api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Pipeline not found in this project",
        ));
    }

    let commit_sha = normalize_optional(params.commit_sha);
    let branch = normalize_optional(params.branch)
        .or_else(|| normalize_optional(project.get::<Option<String>, _>("default_branch")));
    // The dialog shows the head commit's subject next to its hash, so read
    // both from the source. Drafted notes list commits oldest first and skip
    // some, so their first line is not the head commit.
    let (target_commit, target_commit_title) = match commit_sha {
        Some(commit_sha) => (commit_sha, None),
        None => {
            let head = crate::integrations::resolve_branch_head(
                &pool,
                &state.encryption_key,
                &repository_id,
                branch.as_deref().ok_or_else(|| {
                    api_err(
                        StatusCode::BAD_REQUEST,
                        "invalid_input",
                        "Provide branch or commit_sha",
                    )
                })?,
            )
            .await?;
            (head.sha, head.title)
        }
    };
    let base_commit: Option<String> = sqlx::query_scalar(
        "SELECT commit_sha FROM builds \
         WHERE project_id = ?1 AND pipeline_id = ?2 AND status = 'succeeded' \
           AND commit_sha IS NOT NULL \
         ORDER BY build_number DESC LIMIT 1",
    )
    .bind(&project_id)
    .bind(&params.pipeline_id)
    .fetch_optional(&pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to fetch previous build revision");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch previous build revision",
        )
    })?;
    let markdown = match base_commit.as_deref() {
        Some(base) if base != target_commit => changelog_markdown(
            crate::integrations::compare_commits(
                &pool,
                &state.encryption_key,
                &repository_id,
                base,
                &target_commit,
            )
            .await?,
        ),
        _ => String::new(),
    };

    Ok(Json(BuildChangelogPreviewResponse {
        base_commit,
        target_commit,
        target_commit_title,
        markdown,
    }))
}

/// Reject a build whose Google Play publish step would fail because its
/// service account secret is missing, instead of failing after the build.
async fn require_google_play_secret(
    pool: &sqlx::SqlitePool,
    project_id: &str,
    pipeline_id: &str,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let store_error = |e: anyhow::Error| {
        error!(error = %e, "failed to check Google Play publishing");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to check Google Play publishing",
        )
    };
    let Some((config, _)) = crate::pipeline_publish::load_google_play(pool, pipeline_id)
        .await
        .map_err(store_error)?
    else {
        return Ok(());
    };
    if !config.enabled
        || crate::secrets::secret_name_visible(
            pool,
            project_id,
            Some(pipeline_id),
            &config.service_account_secret,
        )
        .await
        .map_err(store_error)?
    {
        return Ok(());
    }
    Err(api_err(
        StatusCode::CONFLICT,
        "publish_secret_missing",
        format!(
            "Google Play publishing needs the secret {}, which is not set. Add it or turn off \
             Google Play publishing before running this build.",
            config.service_account_secret
        ),
    ))
}

/// What a build of `workflow` signs and publishes with, from the pipeline's
/// workflow settings and the file's `signing`. `Err` explains a reference
/// the project's credential library cannot satisfy.
async fn workflow_binding(
    pool: &sqlx::SqlitePool,
    project_id: &str,
    pipeline_id: &str,
    file: Option<&RepositoryConfig>,
    workflow: Option<&str>,
    selected_platforms: Option<&[BuildPlatform]>,
) -> Result<crate::signing_identities::WorkflowBinding, String> {
    let plan = file.and_then(|config| {
        config
            .plan(oore_contract::PlanRequest {
                workflow,
                selected_platforms,
                ..oore_contract::PlanRequest::default()
            })
            .ok()
    });
    let (signing, app_store, environments, review) = plan.map_or_default(|plan| {
        let review = plan
            .publish
            .app_store
            .as_ref()
            .filter(|planned| planned.error.is_none())
            .and_then(|planned| {
                crate::signing_identities::AppStoreReview::from_spec(&planned.spec)
            });
        (
            plan.signing,
            plan.publish.needs_app_store_export(),
            plan.publish.environments,
            review,
        )
    });
    let mut binding = crate::signing_identities::resolve_workflow_binding(
        pool,
        project_id,
        pipeline_id,
        workflow,
        &signing,
        app_store,
        &environments,
    )
    .await?;
    if !binding.publish_disabled {
        binding.app_store_review = review;
    }
    Ok(binding)
}

/// `POST /v1/projects/{project_id}/builds` — create a new build (manual/API trigger).
pub async fn create_build(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(project_id): Path<String>,
    Json(req): Json<CreateBuildRequest>,
) -> Result<(StatusCode, Json<CreateBuildResponse>), (StatusCode, Json<ApiError>)> {
    let pool = state.db.clone();

    let effective = resolve_effective_project_role(
        &pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, ProjectPermission::TriggerBuild)?;

    let requested_branch = normalize_optional(req.branch);
    let mut commit_sha = normalize_optional(req.commit_sha);
    let trigger_ref = normalize_optional(req.trigger_ref);
    let changelog = normalize_optional(req.changelog);
    if changelog.as_ref().is_some_and(|value| value.len() > 4_000) {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Changelog must be 4,000 characters or fewer",
        ));
    }
    let rehearsal = req.rehearsal.unwrap_or(false);
    let store_notes = normalize_optional(req.store_notes);
    if store_notes
        .as_ref()
        .is_some_and(|value| value.chars().count() > 4_000)
    {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Release notes must be 4,000 characters or fewer",
        ));
    }

    // Verify project exists and has source linkage.
    let project_row =
        sqlx::query("SELECT repository_id, default_branch FROM projects WHERE id = ?1")
            .bind(&project_id)
            .fetch_optional(&pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to fetch project");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to fetch project",
                )
            })?
            .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Project not found"))?;

    let repository_id: Option<String> = project_row.get("repository_id");
    if repository_id.is_none() {
        return Err(api_err(
            StatusCode::CONFLICT,
            "source_not_configured",
            "Project is not linked to a source repository. Link a repository before triggering builds.",
        ));
    }

    let default_branch = normalize_optional(project_row.get::<Option<String>, _>("default_branch"));
    let branch = requested_branch.or_else(|| {
        if commit_sha.is_none() {
            default_branch.clone()
        } else {
            None
        }
    });
    if commit_sha.is_none() && branch.is_none() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Provide branch or commit_sha, or set a project default_branch before triggering builds.",
        ));
    }
    let trigger_ref = trigger_ref.or_else(|| branch.clone());

    // Verify pipeline exists and belongs to this project
    let pipeline_row = sqlx::query(
        "SELECT id, config_path, execution_config, concurrency, \
                timeout_minutes, approval_policy, workflow \
         FROM pipelines WHERE id = ?1 AND project_id = ?2",
    )
    .bind(&req.pipeline_id)
    .bind(&project_id)
    .fetch_optional(&pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to fetch pipeline");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch pipeline",
        )
    })?
    .ok_or_else(|| {
        api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Pipeline not found in this project",
        )
    })?;

    let config_path: String = pipeline_row.get("config_path");
    let execution_config_json: String = pipeline_row
        .try_get("execution_config")
        .unwrap_or_else(|_| "{}".to_string());
    let execution_config = parse_execution_config(&execution_config_json);
    let selected_platforms =
        validate_selected_platforms(req.platforms, &execution_config.platforms)?;
    let concurrency_json: String = pipeline_row.get("concurrency");
    let concurrency: ConcurrencyPolicy =
        serde_json::from_str(&concurrency_json).unwrap_or_default();
    let (timeout_minutes, approval_policy) = pipeline_gates(&pipeline_row);
    let approval_required = approval_policy.applies_to("manual");

    let builds_android = selected_platforms
        .as_deref()
        .unwrap_or(&execution_config.platforms)
        .contains(&BuildPlatform::Android);
    if builds_android {
        require_google_play_secret(&pool, &project_id, &req.pipeline_id).await?;
    }

    if commit_sha.is_none() {
        commit_sha = Some(
            crate::integrations::resolve_branch_commit(
                &pool,
                &state.encryption_key,
                repository_id
                    .as_deref()
                    .expect("repository linkage checked"),
                branch.as_deref().expect("branch presence checked"),
            )
            .await?,
        );
    }

    // The request's workflow, else the pipeline's default.
    let workflow = match normalize_optional(req.workflow) {
        Some(name) => Some(crate::pipelines::normalize_workflow_name(&name)?),
        None => pipeline_row.try_get("workflow").ok().flatten(),
    };
    let file = crate::pipelines::check_build_workflow(
        &state,
        &project_id,
        &config_path,
        commit_sha.as_deref().expect("commit resolved"),
        workflow.as_deref(),
    )
    .await?;
    let binding = workflow_binding(
        &pool,
        &project_id,
        &req.pipeline_id,
        file.as_deref(),
        workflow.as_deref(),
        selected_platforms.as_deref(),
    )
    .await
    .map_err(|message| api_err(StatusCode::BAD_REQUEST, "invalid_signing", message))?;
    let approval_required = binding.approval_required.unwrap_or(approval_required);

    let now = now_unix();
    let build_id = Uuid::new_v4().to_string();

    let repo_url = resolve_repository_clone_url(
        &pool,
        repository_id
            .as_deref()
            .expect("repository linkage checked"),
    )
    .await?;
    if repo_url.is_none() {
        return Err(api_err(
            StatusCode::CONFLICT,
            "source_unresolvable",
            "Project source repository could not be resolved. Reconnect the source integration and repository mapping.",
        ));
    }

    let mut config_snapshot = create_config_snapshot(
        &config_path,
        &execution_config,
        timeout_minutes,
        "manual",
        commit_sha.as_deref(),
        branch.as_deref(),
        (
            repository_id
                .as_deref()
                .expect("repository linkage checked"),
            repo_url.as_deref().expect("repository URL checked"),
        ),
    );
    if let Some(selected_platforms) = selected_platforms {
        config_snapshot["selected_platforms"] = serde_json::json!(selected_platforms);
    }
    set_snapshot_workflow_name(&mut config_snapshot, workflow.as_deref());
    binding.write_to(&mut config_snapshot);
    if rehearsal {
        config_snapshot["rehearsal"] = serde_json::json!(true);
    }

    let snapshot_str = config_snapshot.to_string();
    let inserted = insert_build_with_retry(
        &pool,
        &BuildInsertBinds {
            build_id: &build_id,
            project_id: &project_id,
            pipeline_id: &req.pipeline_id,
            actor: Some(&auth.0.email),
            event_type: None,
            trigger_ref: trigger_ref.as_deref(),
            commit_sha: commit_sha.as_deref(),
            branch: branch.as_deref(),
            changelog: changelog.as_deref(),
            config_snapshot: &snapshot_str,
            webhook_id: None,
            now,
            trigger_type: "manual",
            source_build_id: None,
            cancel_previous: concurrency.cancel_previous,
            approval_required,
        },
    )
    .await?;
    if !inserted {
        return Err(api_err(
            StatusCode::CONFLICT,
            "source_changed",
            "The project source changed while this build was being created. Review the source and trigger the build again.",
        ));
    }

    let build_number = fetch_build_number(&pool, &build_id).await?;
    if let Some(notes) = &store_notes {
        save_store_notes(&pool, &build_id, notes).await?;
    }

    // Insert initial build event
    sqlx::query(
        "INSERT INTO build_events (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, NULL, 'queued', ?3, ?4, ?5)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&build_id)
    .bind(&auth.0.email)
    .bind(initial_event_reason("build created", approval_required))
    .bind(now)
    .execute(&pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to insert initial build event");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to record build event")
    })?;

    let details = serde_json::json!({
        "project_id": project_id,
        "pipeline_id": req.pipeline_id,
        "build_number": build_number,
        "trigger_type": "manual",
        "created_by": auth.0.email,
    })
    .to_string();
    let _ = write_audit_log(
        &pool,
        Some(&auth.0.user_id),
        "build_created",
        "build",
        Some(&build_id),
        Some(&details),
    )
    .await;

    if approval_required {
        announce_pending_approval(
            &pool,
            &state.encryption_key,
            &build_id,
            Some(&auth.0.user_id),
        )
        .await;
    }

    info!(
        build_id = %build_id,
        build_number = build_number,
        project_id = %project_id,
        "build created"
    );

    let runner_policy_block_reason =
        runner_policy_block_reason_for_project(&pool, &project_id).await?;
    let build = Build {
        release_outcome: None,
        commit_title: None,
        commit_author: None,
        version_name: None,
        version_code: None,
        superseded_by: None,
        id: build_id,
        project_id,
        pipeline_id: req.pipeline_id,
        build_number,
        status: "queued".to_string(),
        runner_policy_block_reason,
        trigger_type: "manual".to_string(),
        trigger_token_id: auth.0.token_id().map(str::to_owned),
        trigger_token_name: auth.0.token_name().map(str::to_owned),
        trigger_actor: Some(auth.0.email),
        trigger_event: None,
        trigger_ref,
        commit_sha,
        branch,
        changelog,
        store_notes,
        source_build_id: None,
        retry_steps: None,
        approval: pending_approval(approval_required, now),
        workflow: snapshot_workflow(&config_snapshot),
        rehearsal,
        config_snapshot,
        runner_id: None,
        context: None,
        step_results: None,
        exit_code: None,
        queued_at: now,
        started_at: None,
        finished_at: None,
        created_at: now,
        updated_at: now,
    };

    Ok((StatusCode::CREATED, Json(CreateBuildResponse { build })))
}

/// `GET /v1/builds` — list builds with filters.
pub async fn list_builds(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Query(params): Query<ListBuildsQuery>,
) -> ApiResult<ListBuildsResponse> {
    let pool = &state.db;

    let requested_limit = params.limit.unwrap_or(50);
    if requested_limit <= 0 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "limit must be greater than zero",
        ));
    }
    if params.offset.is_some_and(|offset| offset < 0) {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "offset must not be negative",
        ));
    }
    let limit = requested_limit.min(200);
    let offset = params.offset.unwrap_or(0);
    let order_by = build_order_clause(params.sort.as_deref(), params.direction.as_deref())?;

    let viewer =
        (auth.0.role != "owner" && auth.0.role != "admin").then_some(auth.0.user_id.as_str());
    let (mut conditions, mut bind_values) = build_list_conditions(&params, viewer)?;
    if params.mine == Some(true) {
        push_mine_scope(
            &auth.0.user_id,
            &auth.0.email,
            &mut conditions,
            &mut bind_values,
        );
    }

    let where_clause = where_sql(&conditions);

    let count_query = format!("SELECT COUNT(*) FROM builds {where_clause}");
    let list_query = build_list_query(&where_clause, &order_by, bind_values.len());

    // Execute count query
    let mut count_q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(count_query));
    for val in &bind_values {
        count_q = count_q.bind(val);
    }
    let total = count_q.fetch_one(pool).await.unwrap_or(0);

    // Execute list query
    let mut list_q = sqlx::query(sqlx::AssertSqlSafe(list_query));
    for val in &bind_values {
        list_q = list_q.bind(val);
    }
    list_q = list_q.bind(limit).bind(offset);

    let rows = list_q.fetch_all(pool).await.map_err(|e| {
        error!(error = %e, "failed to list builds");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list builds",
        )
    })?;

    let builds = rows.iter().map(row_to_redacted_build).collect();

    Ok(Json(ListBuildsResponse { builds, total }))
}

#[derive(Debug, Deserialize)]
pub struct ListBuildActorsQuery {
    pub project_id: Option<String>,
    pub q: Option<String>,
    pub limit: Option<i64>,
}

/// Distinct actors of the builds `viewer` can see, most recently active first.
async fn query_build_actors(
    pool: &sqlx::SqlitePool,
    params: &ListBuildActorsQuery,
    viewer: Option<&str>,
) -> Result<Vec<String>, ApiErr> {
    let limit = params.limit.unwrap_or(50);
    if limit <= 0 {
        return Err(invalid_input("limit must be greater than zero"));
    }
    let limit = limit.min(200);
    let mut conditions = vec!["builds.trigger_actor IS NOT NULL".to_string()];
    let mut binds = Vec::new();
    push_viewer_scope(viewer, &mut conditions, &mut binds);
    if let Some(project_id) = normalize_optional(params.project_id.clone()) {
        binds.push(project_id);
        conditions.push(format!("builds.project_id = ?{}", binds.len()));
    }
    if let Some(q) = normalize_optional(params.q.clone()) {
        if q.chars().count() > 200 {
            return Err(invalid_input("q must be at most 200 characters"));
        }
        binds.push(format!("%{}%", escape_like(&q.to_lowercase())));
        conditions.push(format!(
            "lower(builds.trigger_actor) LIKE ?{} ESCAPE '\\'",
            binds.len()
        ));
    }
    let sql = format!(
        "SELECT builds.trigger_actor FROM builds WHERE {} \
         GROUP BY builds.trigger_actor \
         ORDER BY MAX(builds.created_at) DESC, builds.trigger_actor LIMIT ?{}",
        conditions.join(" AND "),
        binds.len() + 1
    );
    let mut query = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql));
    for bind in &binds {
        query = query.bind(bind);
    }
    query.bind(limit).fetch_all(pool).await.map_err(|e| {
        error!(error = %e, "failed to list build actors");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list build actors",
        )
    })
}

/// `GET /v1/builds/actors` — who triggered the builds the caller can see.
pub async fn list_build_actors(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Query(params): Query<ListBuildActorsQuery>,
) -> ApiResult<ListBuildActorsResponse> {
    let viewer =
        (auth.0.role != "owner" && auth.0.role != "admin").then_some(auth.0.user_id.as_str());
    let actors = query_build_actors(&state.db, &params, viewer).await?;
    Ok(Json(ListBuildActorsResponse { actors }))
}

#[derive(Debug, Deserialize)]
pub struct GetBuildQuery {
    /// Hold the request up to this many seconds (1 to 60) until the build
    /// changes.
    pub wait: Option<u64>,
    /// With `wait`: answer at once when the build changed after this Unix
    /// time in seconds.
    pub since_updated_at: Option<i64>,
}

/// Longest a `wait` request may hold.
const MAX_BUILD_WAIT_SECS: u64 = 60;
/// Waiting requests one token (or browser session's person) may hold at once.
const MAX_BUILD_WAITS_PER_KEY: usize = 16;
/// Waiting requests one person may hold across all their tokens.
const MAX_BUILD_WAITS_PER_USER: usize = 32;

#[derive(Default)]
struct BuildWaiters {
    by_key: HashMap<String, usize>,
    by_user: HashMap<String, usize>,
}

static BUILD_WAITERS: std::sync::LazyLock<std::sync::Mutex<BuildWaiters>> =
    std::sync::LazyLock::new(Default::default);

/// One held `wait` request, counted against its token (see
/// `SessionInfo::limit_key`) and its person until dropped.
struct BuildWaitSlot {
    user_id: String,
    limit_key: String,
}

impl BuildWaitSlot {
    fn acquire(user_id: &str, limit_key: &str) -> Option<Self> {
        let mut waiters = BUILD_WAITERS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if waiters.by_key.get(limit_key).copied().unwrap_or(0) >= MAX_BUILD_WAITS_PER_KEY
            || waiters.by_user.get(user_id).copied().unwrap_or(0) >= MAX_BUILD_WAITS_PER_USER
        {
            return None;
        }
        *waiters.by_key.entry(limit_key.to_string()).or_default() += 1;
        *waiters.by_user.entry(user_id.to_string()).or_default() += 1;
        Some(Self {
            user_id: user_id.to_string(),
            limit_key: limit_key.to_string(),
        })
    }
}

impl Drop for BuildWaitSlot {
    fn drop(&mut self) {
        let mut waiters = BUILD_WAITERS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let BuildWaiters { by_key, by_user } = &mut *waiters;
        for (map, key) in [(by_key, &self.limit_key), (by_user, &self.user_id)] {
            if let Some(count) = map.get_mut(key) {
                *count -= 1;
                if *count == 0 {
                    map.remove(key);
                }
            }
        }
    }
}

fn is_finished_status(status: &str) -> bool {
    matches!(
        status,
        "succeeded" | "failed" | "canceled" | "timed_out" | "expired"
    )
}

/// Holds a `wait` request until the build changes after `since`, finishes,
/// or `wait` seconds pass. Wakes on the live event hub, which scans for
/// changes only while someone listens, so each waiter costs no queries.
async fn wait_for_build_change(
    state: &AppState,
    auth: &AuthUser,
    build_id: &str,
    wait: u64,
    since: Option<i64>,
) -> Result<(), ApiErr> {
    if !(1..=MAX_BUILD_WAIT_SECS).contains(&wait) {
        return Err(invalid_input("wait must be between 1 and 60 seconds"));
    }
    let pool = &state.db;
    // Subscribe before reading, so a change between the read and the wait
    // still wakes it.
    let mut events = state.events.subscribe();
    let load = || async {
        sqlx::query("SELECT project_id, status, updated_at FROM builds WHERE id = ?1")
            .bind(build_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to fetch build");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to fetch build",
                )
            })
    };
    let Some(row) = load().await? else {
        return Ok(());
    };
    let project_id: String = row.get("project_id");
    let effective = resolve_effective_project_role(
        pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, ProjectPermission::Read)?;
    let status: String = row.get("status");
    let updated_at: i64 = row.get("updated_at");
    let since = since.unwrap_or(updated_at);
    if is_finished_status(&status) || updated_at > since {
        return Ok(());
    }
    let _slot = BuildWaitSlot::acquire(&auth.0.user_id, &auth.0.limit_key()).ok_or_else(|| {
        api_err(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_waits",
            "Too many requests are waiting for builds (16 per token, 32 per person); let one finish, then try again",
        )
    })?;

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(wait);
    loop {
        let event = tokio::time::timeout_at(deadline, events.recv()).await;
        let recheck = match event {
            Err(_) => return Ok(()),
            Ok(Ok(sequenced)) => match sequenced.event {
                crate::events::LiveEvent::Build(changed) => changed.build_id == build_id,
                crate::events::LiveEvent::Resync(_) => true,
                _ => false,
            },
            Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => true,
            Ok(Err(tokio::sync::broadcast::error::RecvError::Closed)) => return Ok(()),
        };
        if recheck {
            let Some(row) = load().await? else {
                return Ok(());
            };
            let status: String = row.get("status");
            let updated_at: i64 = row.get("updated_at");
            if is_finished_status(&status) || updated_at > since {
                return Ok(());
            }
        }
    }
}

/// `GET /v1/builds/{build_id}` — build detail with events timeline.
pub async fn get_build(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
    Query(params): Query<GetBuildQuery>,
) -> ApiResult<BuildDetailResponse> {
    if let Some(wait) = params.wait {
        wait_for_build_change(&state, &auth, &build_id, wait, params.since_updated_at).await?;
    }
    let pool = &state.db;

    let build_row = sqlx::query(
        "SELECT builds.*, projects.name AS project_name, integration_repositories.id AS repository_id, integration_repositories.avatar_url AS project_avatar_url, \
         integration_repositories.full_name AS repository_full_name, integrations.provider AS repository_provider, \
         integrations.host_url AS repository_host_url, pipelines.name AS pipeline_name, runners.name AS runner_name, \
         CASE \
           WHEN builds.status != 'queued' THEN NULL \
           WHEN integration_repositories.id IS NULL \
             OR json_extract(builds.config_snapshot, '$.repository_id') IS NULL \
             OR json_extract(builds.config_snapshot, '$.repository_id') != projects.repository_id \
             THEN 'repository_unavailable' \
           WHEN COALESCE(instance_preferences.direct_macos_runner_paused, 0) = 1 THEN 'instance_paused' \
           ELSE NULL \
         END AS runner_policy_block_reason, \
         (SELECT GROUP_CONCAT(r.state) FROM releases r WHERE r.build_id = builds.id) AS release_states \
         FROM builds \
         LEFT JOIN projects ON projects.id = builds.project_id \
         LEFT JOIN integration_repositories ON integration_repositories.id = projects.repository_id \
         LEFT JOIN integration_installations ON integration_installations.id = integration_repositories.installation_id \
         LEFT JOIN integrations ON integrations.id = integration_installations.integration_id \
         LEFT JOIN instance_preferences ON instance_preferences.id = 1 \
         LEFT JOIN pipelines ON pipelines.id = builds.pipeline_id \
         LEFT JOIN runners ON runners.id = COALESCE(builds.runner_id, CASE WHEN builds.status != 'queued' THEN builds.ran_on_runner_id END) \
         WHERE builds.id = ?1",
    )
        .bind(&build_id)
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

    let project_id: String = build_row.get("project_id");
    let effective = resolve_effective_project_role(
        pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, ProjectPermission::Read)?;

    let mut build = row_to_redacted_build(&build_row);
    if let Some(approval) = build
        .approval
        .as_mut()
        .filter(|approval| approval.state == BuildApprovalState::Pending)
    {
        approval.can_decide = may_decide_build_approval(
            pool,
            &project_id,
            &build_id,
            &effective,
            &auth.0.user_id,
        )
        .await
        .map_or_else(
            |e| {
                warn!(build_id = %build_id, error = %e, "failed to check who may approve the build");
                Some(false)
            },
            Some,
        );
    }

    let events = fetch_build_events(pool, &build_id).await?;
    let retryable_steps = crate::step_retry::retryable_steps(pool, &build)
        .await
        .unwrap_or_else(|e| {
            warn!(build_id = %build_id, error = %e, "failed to check retryable steps");
            Vec::new()
        });

    let queue = crate::queue_estimate::estimate(pool, &build_id, now_unix())
        .await
        .unwrap_or_else(|e| {
            warn!(build_id = %build_id, error = %e, "failed to estimate the queue wait");
            None
        });

    let retention = build_retention(pool, &build_id).await.unwrap_or_else(|e| {
        warn!(build_id = %build_id, error = %e, "failed to work out the build's retention");
        None
    });

    let release_notes = crate::version_notes::for_build(pool, &build_id)
        .await
        .unwrap_or_else(|e| {
            warn!(build_id = %build_id, error = %e, "failed to load the release notes");
            None
        });

    let retries = crate::step_retry::retries_of(pool, &build_id)
        .await
        .unwrap_or_else(|e| {
            warn!(build_id = %build_id, error = %e, "failed to load the build's retries");
            Vec::new()
        });

    Ok(Json(BuildDetailResponse {
        build,
        events,
        retryable_steps,
        queue,
        retention,
        release_notes,
        retries,
    }))
}

/// Why retention keeps a finished build and when its age limit removes it.
pub(crate) async fn build_retention(
    pool: &sqlx::SqlitePool,
    build_id: &str,
) -> Result<Option<oore_contract::BuildRetention>, sqlx::Error> {
    let Some(row) = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT b.project_id, b.status, b.kept_at, \
                COALESCE(b.finished_at, b.created_at) AS finished_at, \
                EXISTS (SELECT 1 FROM releases r WHERE r.build_id = b.id AND {}) AS by_release \
         FROM builds b WHERE b.id = ?1",
        crate::background::RELEASE_KEEPS_BUILD
    )))
    .bind(build_id)
    .fetch_optional(pool)
    .await?
    else {
        return Ok(None);
    };
    let status: String = row.get("status");
    if !matches!(
        status.as_str(),
        "succeeded" | "failed" | "canceled" | "timed_out"
    ) {
        return Ok(None);
    }
    let project_id: String = row.get("project_id");
    let policy = crate::retention::load_effective_policy(pool, &project_id).await?;
    let kept = row.get::<Option<i64>, _>("kept_at").is_some();
    let kept_by_release = row.get::<i64, _>("by_release") != 0;
    let kept_by_status = policy.keep_statuses.iter().any(|kept| kept == &status);
    let expires_at = (policy.enabled && !kept && !kept_by_release && !kept_by_status)
        .then_some(policy.max_age_days)
        .flatten()
        .map(|days| row.get::<i64, _>("finished_at") + days * 86_400);
    Ok(Some(oore_contract::BuildRetention {
        kept,
        kept_by_release,
        kept_by_status,
        expires_at,
    }))
}

/// `POST /v1/builds/{build_id}/cancel` — cancel a build.
pub async fn cancel_build(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
) -> ApiResult<CancelBuildResponse> {
    let pool = &state.db;

    let project_id: String = sqlx::query_scalar("SELECT project_id FROM builds WHERE id = ?1")
        .bind(&build_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch build project for cancel");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;

    let effective = resolve_effective_project_role(
        pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, ProjectPermission::CancelBuild)?;

    let build = transition_build(
        pool,
        &build_id,
        BuildStatus::Canceled,
        Some(&auth.0.email),
        Some("canceled by user"),
    )
    .await?;

    let details = serde_json::json!({
        "canceled_by": auth.0.email,
        "from_status": build.status,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "build_canceled",
        "build",
        Some(&build_id),
        Some(&details),
    )
    .await;

    // Publish event for notification dispatch
    state
        .scheduler
        .publish_event(crate::scheduler::BuildStateEvent {
            build_id: build_id.clone(),
            from_status: None,
            to_status: "canceled".to_string(),
            actor: Some(auth.0.email.clone()),
            reason: Some("canceled by user".to_string()),
            timestamp: crate::util::now_unix(),
        });

    info!(build_id = %build_id, canceled_by = %auth.0.email, "build canceled");

    Ok(Json(CancelBuildResponse { build }))
}

const MAX_APPROVAL_REASON_LENGTH: usize = 1_000;

/// `POST /v1/builds/{build_id}/approve` — let runners claim a gated build.
pub async fn approve_build(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
    body: Option<Json<BuildApprovalRequest>>,
) -> ApiResult<BuildApprovalResponse> {
    decide_build_approval(&state, &auth, &build_id, body, BuildApprovalState::Approved).await
}

/// `POST /v1/builds/{build_id}/reject` — cancel a gated build.
pub async fn reject_build(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
    body: Option<Json<BuildApprovalRequest>>,
) -> ApiResult<BuildApprovalResponse> {
    decide_build_approval(&state, &auth, &build_id, body, BuildApprovalState::Rejected).await
}

/// Record a maintainer's decision on a build waiting for approval. Approval
/// leaves the build queued for runners; rejection cancels it. Returns the new
/// build status and the timeline reason.
pub(crate) async fn record_build_approval(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    actor: &str,
    decision: BuildApprovalState,
    reason: Option<&str>,
    now: i64,
) -> Result<(&'static str, String), (StatusCode, Json<ApiError>)> {
    let (to_status, event_reason) = match decision {
        BuildApprovalState::Approved => ("queued", "approved"),
        BuildApprovalState::Rejected => ("canceled", "rejected"),
        BuildApprovalState::Pending => {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "Pending is not an approval decision",
            ));
        }
    };
    let event_reason = match reason {
        Some(reason) => format!("{event_reason} by {actor}: {reason}"),
        None => format!("{event_reason} by {actor}"),
    };

    let mut tx = pool.begin().await.map_err(|e| {
        error!(error = %e, "failed to start approval transaction");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to record approval",
        )
    })?;
    let updated = sqlx::query(
        "UPDATE builds SET status = ?1, approval_state = ?2, approval_decided_by = ?3, \
                approval_decided_at = ?4, approval_reason = ?5, updated_at = ?4, \
                finished_at = CASE WHEN ?1 = 'canceled' THEN ?4 ELSE finished_at END \
         WHERE id = ?6 AND status = 'queued' AND approval_state = 'pending'",
    )
    .bind(to_status)
    .bind(decision.to_string())
    .bind(actor)
    .bind(now)
    .bind(reason)
    .bind(build_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!(error = %e, build_id, "failed to record build approval");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to record approval",
        )
    })?;
    if updated.rows_affected() == 0 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "not_awaiting_approval",
            "This build is not waiting for approval",
        ));
    }
    sqlx::query(
        "INSERT INTO build_events (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, 'queued', ?3, ?4, ?5, ?6)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(build_id)
    .bind(to_status)
    .bind(actor)
    .bind(&event_reason)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        error!(error = %e, build_id, "failed to record approval event");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to record approval",
        )
    })?;
    tx.commit().await.map_err(|e| {
        error!(error = %e, build_id, "failed to commit build approval");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to record approval",
        )
    })?;
    Ok((to_status, event_reason))
}

/// Whether this caller may approve or reject the build, by the same rules
/// as `decide_build_approval`: a build that publishes to an environment with
/// an approval rule is decided by that environment's approvers.
pub(crate) async fn may_decide_build_approval(
    pool: &sqlx::SqlitePool,
    project_id: &str,
    build_id: &str,
    role: &EffectiveProjectRole,
    user_id: &str,
) -> anyhow::Result<bool> {
    let environments = crate::signing_identities::job_approval_environments(pool, build_id).await?;
    if environments.is_empty() {
        return Ok(check_project_permission(
            role,
            ProjectPermission::ApproveBuild,
        ));
    }
    match crate::environments::check_build_approver(
        pool,
        project_id,
        role,
        Some(user_id),
        &environments,
    )
    .await
    {
        Ok(()) => Ok(true),
        Err(crate::environments::EnvironmentError::Forbidden(_)) => Ok(false),
        Err(other) => Err(anyhow::anyhow!(
            "failed to check the track's approvers: {other:?}"
        )),
    }
}

/// Whether a person, by their own role, may decide a build that publishes to
/// these environments. Picks who sees and hears about a track's approvals.
pub(crate) async fn person_may_approve_for_environments(
    pool: &sqlx::SqlitePool,
    project_id: &str,
    user_id: &str,
    instance_role: &str,
    environment_ids: &[String],
) -> anyhow::Result<bool> {
    let role =
        crate::project_rbac::person_project_role(pool, user_id, instance_role, project_id).await?;
    match crate::environments::check_build_approver(
        pool,
        project_id,
        &role,
        Some(user_id),
        environment_ids,
    )
    .await
    {
        Ok(()) => Ok(true),
        Err(crate::environments::EnvironmentError::Forbidden(_)) => Ok(false),
        Err(other) => Err(anyhow::anyhow!(
            "failed to check the track's approvers: {other:?}"
        )),
    }
}

async fn decide_build_approval(
    state: &AppState,
    auth: &AuthUser,
    build_id: &str,
    body: Option<Json<BuildApprovalRequest>>,
    decision: BuildApprovalState,
) -> ApiResult<BuildApprovalResponse> {
    let pool = &state.db;
    let reason = normalize_optional(body.and_then(|Json(body)| body.reason));
    if reason
        .as_ref()
        .is_some_and(|reason| reason.len() > MAX_APPROVAL_REASON_LENGTH)
    {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            format!("Reason must be {MAX_APPROVAL_REASON_LENGTH} characters or fewer"),
        ));
    }

    let project_id: String = sqlx::query_scalar("SELECT project_id FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch build project for approval");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;
    let effective = resolve_effective_project_role(
        pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    // A build that publishes to an environment with an approval rule is
    // decided by that environment's approvers, as a promotion would be.
    let environments = crate::signing_identities::job_approval_environments(pool, build_id)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load the build's environments");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build",
            )
        })?;
    if environments.is_empty() {
        require_project_permission(&effective, ProjectPermission::ApproveBuild)?;
    } else {
        crate::environments::check_build_approver(
            pool,
            &project_id,
            &effective,
            Some(&auth.0.user_id),
            &environments,
        )
        .await
        .map_err(|error| match error {
            crate::environments::EnvironmentError::Forbidden(message) => {
                api_err(StatusCode::FORBIDDEN, "forbidden", message)
            }
            other => {
                error!(error = ?other, "failed to check the environment's approvers");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to check who may approve this build",
                )
            }
        })?;
    }

    let now = now_unix();
    let (to_status, event_reason) = record_build_approval(
        pool,
        build_id,
        &auth.0.email,
        decision,
        reason.as_deref(),
        now,
    )
    .await?;
    let audit_action = match decision {
        BuildApprovalState::Rejected => "build_rejected",
        _ => "build_approved",
    };

    let details = serde_json::json!({
        "project_id": project_id,
        "decided_by": auth.0.email,
        "reason": reason,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        audit_action,
        "build",
        Some(build_id),
        Some(&details),
    )
    .await;

    state
        .scheduler
        .publish_event(crate::scheduler::BuildStateEvent {
            build_id: build_id.to_string(),
            from_status: Some("queued".to_string()),
            to_status: to_status.to_string(),
            actor: Some(auth.0.email.clone()),
            reason: Some(event_reason),
            timestamp: now,
        });

    info!(build_id, decided_by = %auth.0.email, decision = %decision, "build approval decided");

    let row = sqlx::query("SELECT * FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to reload build after approval");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to reload build",
            )
        })?;
    Ok(Json(BuildApprovalResponse {
        build: row_to_build(&row),
    }))
}

/// `POST /v1/builds/{build_id}/rerun` — re-run a build with the same parameters.
pub async fn rerun_build(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
) -> Result<(StatusCode, Json<RerunBuildResponse>), (StatusCode, Json<ApiError>)> {
    let build = queue_rerun(&state, &auth, build_id, None).await?;
    Ok((StatusCode::CREATED, Json(RerunBuildResponse { build })))
}

/// Queue a new build from a finished one. With `retry_steps`, the new build
/// only runs those steps against the source build's stored artifacts.
pub(crate) async fn queue_rerun(
    state: &AppState,
    auth: &AuthUser,
    build_id: String,
    retry_steps: Option<Vec<String>>,
) -> Result<Build, (StatusCode, Json<ApiError>)> {
    let pool = &state.db;

    // Fetch source build
    let source_row = sqlx::query(
        "SELECT id, project_id, pipeline_id, build_number, status, \
         trigger_ref, commit_sha, branch, changelog, store_notes, config_snapshot, \
         approval_requested_at, step_results \
         FROM builds WHERE id = ?1",
    )
    .bind(&build_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to fetch source build for rerun");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch build",
        )
    })?
    .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))?;

    // Verify source build is terminal
    let source_status: String = source_row.get("status");
    let is_terminal = matches!(
        source_status.as_str(),
        "succeeded" | "failed" | "canceled" | "timed_out" | "expired"
    );
    if !is_terminal {
        return Err(api_err(
            StatusCode::CONFLICT,
            "build_not_terminal",
            "Cannot re-run a build that is still in progress",
        ));
    }

    let project_id: String = source_row.get("project_id");
    let pipeline_id: String = source_row.get("pipeline_id");
    let source_build_number: i64 = source_row.get("build_number");

    // Check project-level TriggerBuild permission
    let effective = resolve_effective_project_role(
        pool,
        &auth.0.user_id,
        &auth.0.role,
        &project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, ProjectPermission::TriggerBuild)?;

    // A rerun must remain bound to the exact source an Owner/Admin currently
    // trusts for this project. Legacy snapshots can be upgraded only when
    // their immutable clone URL still matches that source.
    let current_source = sqlx::query(
        "SELECT p.repository_id, \
         CASE \
           WHEN i.provider = 'local_git' THEN r.html_url \
           ELSE i.host_url || '/' || r.full_name || '.git' \
         END AS repo_url \
         FROM projects p \
         LEFT JOIN integration_repositories r ON r.id = p.repository_id \
         LEFT JOIN integration_installations inst ON inst.id = r.installation_id \
         LEFT JOIN integrations i ON i.id = inst.integration_id \
         WHERE p.id = ?1",
    )
    .bind(&project_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, project_id = %project_id, "failed to resolve project source for rerun");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to resolve project source",
        )
    })?
    .ok_or_else(|| {
        api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Project no longer exists",
        )
    })?;

    let current_repository_id: Option<String> = current_source.get("repository_id");
    let current_repo_url: Option<String> = current_source.get("repo_url");
    let Some(current_repository_id) = current_repository_id else {
        return Err(api_err(
            StatusCode::CONFLICT,
            "source_changed",
            "This build's source is no longer linked to the project. Choose the intended source, then trigger a new build.",
        ));
    };
    let current_repo_url = current_repo_url
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            api_err(
                StatusCode::CONFLICT,
                "source_changed",
                "This build's source can no longer be resolved. Repair the project source, then trigger a new build.",
            )
        })?;

    // Clone parameters from source build.
    let raw_config_snapshot: String = source_row.get("config_snapshot");
    let mut config_snapshot: serde_json::Value = serde_json::from_str(&raw_config_snapshot)
        .map_err(|_| {
            api_err(
                StatusCode::CONFLICT,
                "source_changed",
                "This build predates reliable source tracking. Trigger a new build from the project's current source.",
            )
        })?;
    let snapshot_repository_id = config_snapshot
        .get("repository_id")
        .and_then(serde_json::Value::as_str);
    match snapshot_repository_id {
        Some(repository_id) if repository_id == current_repository_id => {}
        Some(_) => {
            return Err(api_err(
                StatusCode::CONFLICT,
                "source_changed",
                "The project source changed after this build was created. Trigger a new build from the current source.",
            ));
        }
        None => {
            let legacy_repo_url = config_snapshot
                .get("repo_url")
                .and_then(serde_json::Value::as_str)
                .map(str::trim);
            if legacy_repo_url != Some(current_repo_url.as_str()) {
                return Err(api_err(
                    StatusCode::CONFLICT,
                    "source_changed",
                    "The project source changed after this build was created. Trigger a new build from the current source.",
                ));
            }
            let Some(snapshot) = config_snapshot.as_object_mut() else {
                return Err(api_err(
                    StatusCode::CONFLICT,
                    "source_changed",
                    "This build predates reliable source tracking. Trigger a new build from the project's current source.",
                ));
            };
            snapshot.insert(
                "repository_id".to_string(),
                serde_json::Value::String(current_repository_id),
            );
        }
    }
    // A rerun follows the pipeline's current timeout and approval policy. A
    // build that was gated stays gated, whatever event started it.
    let pipeline_row =
        sqlx::query("SELECT timeout_minutes, approval_policy FROM pipelines WHERE id = ?1")
            .bind(&pipeline_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to fetch pipeline for rerun");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to fetch pipeline",
                )
            })?
            .ok_or_else(|| {
                api_err(
                    StatusCode::NOT_FOUND,
                    "not_found",
                    "Pipeline no longer exists",
                )
            })?;
    let (timeout_minutes, approval_policy) = pipeline_gates(&pipeline_row);
    // `approval_requested_at` outlives the approval state, which is cleared
    // when a pending build ends without a decision.
    // A store upload retried on its own stays gated whenever its source
    // was, since that gate may have come from the workflow rather than the
    // pipeline (a rehearsal's release goes through here). An environment's
    // approval rule follows the build into its rerun.
    let source_gated = source_row
        .get::<Option<i64>, _>("approval_requested_at")
        .is_some();
    let approval_required = approval_policy.applies_to("manual")
        || config_snapshot
            .get("environment_approval")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
        || (source_gated && (approval_policy.required || retry_steps.is_some()));
    if let Some(snapshot) = config_snapshot.as_object_mut() {
        snapshot.insert(
            "timeout_secs".to_string(),
            serde_json::json!(i64::from(timeout_minutes) * 60),
        );
        let step_results: Option<String> = source_row.get("step_results");
        crate::step_retry::set_retry_snapshot(
            snapshot,
            retry_steps.as_deref(),
            step_results.as_deref(),
        );
    }
    let event_type = if retry_steps.is_some() {
        "retry"
    } else {
        "rerun"
    };

    let config_snapshot_str = config_snapshot.to_string();
    let branch: Option<String> = source_row.get("branch");
    let commit_sha: Option<String> = source_row.get("commit_sha");
    let trigger_ref: Option<String> = source_row.get("trigger_ref");
    let changelog: Option<String> = source_row.get("changelog");
    let store_notes: Option<String> = source_row.get("store_notes");

    let now = now_unix();
    let new_build_id = Uuid::new_v4().to_string();

    // Insert new build (skip concurrency policy — explicit user action)
    let inserted = insert_build_with_retry(
        pool,
        &BuildInsertBinds {
            build_id: &new_build_id,
            project_id: &project_id,
            pipeline_id: &pipeline_id,
            actor: Some(&auth.0.email),
            event_type: Some(event_type),
            trigger_ref: trigger_ref.as_deref(),
            commit_sha: commit_sha.as_deref(),
            branch: branch.as_deref(),
            changelog: changelog.as_deref(),
            config_snapshot: &config_snapshot_str,
            webhook_id: None,
            now,
            trigger_type: "manual",
            source_build_id: Some(&build_id),
            cancel_previous: false,
            approval_required,
        },
    )
    .await?;
    if !inserted {
        // Another retry of the same upload may have been created meanwhile.
        if let Some(steps) = &retry_steps
            && let Ok(Some((_, build_number))) =
                crate::step_retry::active_retry(pool, &build_id, steps).await
        {
            return Err(crate::step_retry::retry_in_progress(
                steps.join(", ").as_str(),
                build_number,
            ));
        }
        return Err(api_err(
            StatusCode::CONFLICT,
            "source_changed",
            "The project source changed while this rerun was being created. Trigger a new build from the current source.",
        ));
    }

    let build_number = fetch_build_number(pool, &new_build_id).await?;
    if let Some(notes) = &store_notes {
        save_store_notes(pool, &new_build_id, notes).await?;
    }

    // Insert initial build event
    let reason = initial_event_reason(
        &match &retry_steps {
            Some(steps) => format!(
                "retry of {} from build #{}",
                steps.join(", "),
                source_build_number
            ),
            None => format!("re-run of build #{}", source_build_number),
        },
        approval_required,
    );
    sqlx::query(
        "INSERT INTO build_events (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, NULL, 'queued', ?3, ?4, ?5)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&new_build_id)
    .bind(&auth.0.email)
    .bind(&reason)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to insert build event for rerun");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to record build event")
    })?;

    // Audit log
    let details = serde_json::json!({
        "project_id": project_id,
        "pipeline_id": pipeline_id,
        "build_number": build_number,
        "trigger_type": "manual",
        "source_build_id": build_id,
        "retry_steps": retry_steps,
        "created_by": auth.0.email,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        if retry_steps.is_some() {
            "build_step_retry"
        } else {
            "build_rerun"
        },
        "build",
        Some(&new_build_id),
        Some(&details),
    )
    .await;

    if approval_required {
        announce_pending_approval(
            pool,
            &state.encryption_key,
            &new_build_id,
            Some(&auth.0.user_id),
        )
        .await;
    }

    info!(
        build_id = %new_build_id,
        build_number = build_number,
        source_build_id = %build_id,
        project_id = %project_id,
        "build re-run created"
    );

    let runner_policy_block_reason =
        runner_policy_block_reason_for_project(pool, &project_id).await?;
    let build = Build {
        release_outcome: None,
        commit_title: None,
        commit_author: None,
        version_name: None,
        version_code: None,
        superseded_by: None,
        id: new_build_id,
        project_id,
        pipeline_id,
        build_number,
        status: "queued".to_string(),
        runner_policy_block_reason,
        trigger_type: "manual".to_string(),
        trigger_actor: Some(auth.0.email.clone()),
        trigger_token_id: auth.0.token_id().map(str::to_owned),
        trigger_token_name: auth.0.token_name().map(str::to_owned),
        trigger_event: Some(event_type.to_string()),
        trigger_ref,
        commit_sha,
        branch,
        changelog,
        store_notes,
        source_build_id: Some(build_id),
        retry_steps,
        approval: pending_approval(approval_required, now),
        workflow: snapshot_workflow(&config_snapshot),
        rehearsal: snapshot_rehearsal(&config_snapshot),
        config_snapshot,
        runner_id: None,
        context: None,
        step_results: None,
        exit_code: None,
        queued_at: now,
        started_at: None,
        finished_at: None,
        created_at: now,
        updated_at: now,
    };

    Ok(build)
}

/// What changed in a webhook revision, for path filters.
pub enum ChangeSet<'a> {
    /// The provider did not say; path filters let the build through.
    Unknown,
    /// Files listed in the push payload.
    Files(&'a [String]),
    /// Ask the provider for the files changed from `base` to `head`.
    Compare { base: &'a str, head: &'a str },
}

/// A normalized webhook revision that may start builds.
pub struct WebhookBuildTrigger<'a> {
    pub webhook_id: &'a str,
    pub integration_id: &'a str,
    pub repo_full_name: &'a str,
    /// Provider event name, e.g. `push` or `Merge Request Hook`.
    pub event_type: &'a str,
    pub branch: Option<&'a str>,
    /// Set for tag pushes, which match `trigger_config.tags`.
    pub tag: Option<&'a str>,
    /// The branch a pull or merge request targets, which `.oore.yaml`
    /// `on.pull_request.branches` matches.
    pub target_branch: Option<&'a str>,
    pub commit_sha: Option<&'a str>,
    pub actor: Option<&'a str>,
    pub changes: ChangeSet<'a>,
}

/// A pipeline's repository file at a webhook revision, for its `on`. A
/// missing or invalid file leaves the pipeline's trigger settings in charge,
/// as before `on` was applied; an invalid file then fails the build with its
/// error. `Err` carries why the provider could not be read.
async fn pipeline_file_at(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    project_id: &str,
    config_path: &str,
    commit_sha: &str,
) -> Result<Option<RepositoryConfig>, String> {
    use crate::repository_workflows::{PipelineFile, load_pipeline_file};
    match load_pipeline_file(
        pool,
        encryption_key,
        project_id,
        config_path,
        Some(commit_sha),
    )
    .await
    {
        Ok(Some(PipelineFile::Parsed { config, .. })) => Ok(Some(*config)),
        Ok(Some(PipelineFile::Invalid { path, error })) => {
            info!(
                project_id,
                path = %path,
                error = %error,
                "pipeline file is invalid; its trigger settings apply"
            );
            Ok(None)
        }
        Ok(_) => Ok(None),
        Err((status, body)) => Err(format!("{status}: {}", body.0.error)),
    }
}

/// Trigger builds from a webhook event.
///
/// Called from webhooks.rs after webhook normalization.
/// Resolves matching projects/pipelines and creates build records.
pub async fn trigger_build_from_webhook(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    trigger: &WebhookBuildTrigger<'_>,
) -> Result<Vec<Build>, (StatusCode, Json<ApiError>)> {
    let WebhookBuildTrigger {
        webhook_id,
        integration_id,
        repo_full_name,
        branch,
        tag,
        target_branch,
        commit_sha,
        actor,
        ..
    } = *trigger;
    // Tag pushes arrive as `push` on GitHub; store and filter them as tag_push.
    let event_type = if tag.is_some() {
        "tag_push"
    } else {
        trigger.event_type
    };
    let canonical_event = TriggerConfig::normalize_event(event_type);
    let trigger_ref = tag.or(branch);

    // Find projects linked to this repository
    let project_rows = sqlx::query(
        "SELECT p.id, p.repository_id, \
                CASE WHEN source.provider = 'local_git' THEN r.html_url \
                     ELSE source.host_url || '/' || r.full_name || '.git' END AS repo_url, \
                COALESCE(pref.direct_macos_runner_paused, 0) AS direct_macos_runner_paused \
         FROM projects p \
         JOIN integration_repositories r ON r.id = p.repository_id \
         JOIN integration_installations i ON i.id = r.installation_id \
         JOIN integrations source ON source.id = i.integration_id \
         LEFT JOIN instance_preferences pref ON pref.id = 1 \
         WHERE i.integration_id = ?1 AND r.full_name = ?2",
    )
    .bind(integration_id)
    .bind(repo_full_name)
    .fetch_all(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to find projects for repo");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to resolve project",
        )
    })?;

    if project_rows.is_empty() {
        info!(repo = %repo_full_name, "no projects linked to this repository");
        return Ok(Vec::new());
    }

    let mut created_builds = Vec::new();
    let now = now_unix();
    // Fetched at most once, and only when a pipeline filters on paths.
    let mut compared_files: Option<Option<Vec<String>>> = None;
    // Pipeline files at this revision, read once per project and path.
    let mut pipeline_files: HashMap<(String, String), Result<Option<RepositoryConfig>, String>> =
        HashMap::new();
    // The first pipeline that could not be matched for want of its file;
    // returned after every other pipeline had its chance to build.
    let mut deferred: Option<(StatusCode, Json<ApiError>)> = None;
    let file_event = match (canonical_event.as_str(), tag, branch) {
        (_, Some(tag), _) => Some(TriggerEvent::Tag { tag }),
        ("push", None, Some(branch)) => Some(TriggerEvent::Push { branch }),
        ("pull_request", None, _) => Some(TriggerEvent::PullRequest { target_branch }),
        _ => None,
    };

    for project_row in &project_rows {
        let project_id: String = project_row.get("id");
        let repository_id: String = project_row.get("repository_id");
        let runner_policy_block_reason = (project_row.get::<i32, _>("direct_macos_runner_paused")
            != 0)
            .then_some(RunnerPolicyBlockReason::InstancePaused);
        let repo_url = project_row
            .get::<Option<String>, _>("repo_url")
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty());
        let Some(repo_url) = repo_url else {
            warn!(
                project_id = %project_id,
                repo_full_name = %repo_full_name,
                "skipping webhook-triggered builds because repository URL could not be resolved"
            );
            continue;
        };

        // ponytail: one pipeline query per linked project; batch when repositories commonly map to many projects.
        // Find enabled pipelines for this project
        let pipeline_rows = sqlx::query(
            "SELECT id, config_path, execution_config, trigger_config, concurrency, \
                    timeout_minutes, approval_policy, workflow \
             FROM pipelines WHERE project_id = ?1 AND enabled = 1",
        )
        .bind(&project_id)
        .fetch_all(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch pipelines");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch pipelines",
            )
        })?;

        for pipeline_row in &pipeline_rows {
            let pipeline_id: String = pipeline_row.get("id");
            let config_path: String = pipeline_row.get("config_path");
            let execution_config_json: String = pipeline_row
                .try_get("execution_config")
                .unwrap_or_else(|_| "{}".to_string());
            let execution_config = parse_execution_config(&execution_config_json);
            let trigger_config_json: String = pipeline_row.get("trigger_config");
            let concurrency_json: String = pipeline_row.get("concurrency");
            let concurrency: ConcurrencyPolicy =
                serde_json::from_str(&concurrency_json).unwrap_or_default();
            let (timeout_minutes, approval_policy) = pipeline_gates(pipeline_row);

            // Parse and apply trigger config filter
            let trigger_config: TriggerConfig =
                serde_json::from_str(&trigger_config_json).unwrap_or_else(|e| {
                    warn!(error = %e, pipeline_id = %pipeline_id, "invalid trigger_config JSON, using default");
                    TriggerConfig::default()
                });

            // A v2 file's `on` replaces the trigger settings. Without a
            // revision there is no file to read, and the build is skipped
            // below anyway.
            let workflow: Option<String> = pipeline_row.try_get("workflow").ok().flatten();
            let sha = commit_sha.filter(|sha| !sha.is_empty());
            if sha.is_some() && file_event.is_none() && workflow.is_some() {
                // No `on` can match an event that is not a push, pull request
                // or tag, so the file is not read. A pipeline with a workflow
                // builds from a v2 file and must not fall back to its trigger
                // settings.
                debug!(
                    pipeline_id = %pipeline_id,
                    event_type = %event_type,
                    "event is not a push, pull request or tag; skipping a pipeline with a workflow"
                );
                continue;
            }
            // Each (workflow, `on`) this event may start. A pipeline without a
            // default workflow fans out to every workflow in its file.
            let candidates: Vec<(Option<String>, Option<TriggerSpec>)> = match sha
                .filter(|_| file_event.is_some())
            {
                Some(sha) => {
                    let key = (project_id.clone(), config_path.trim().to_string());
                    if !pipeline_files.contains_key(&key) {
                        let config =
                            pipeline_file_at(pool, encryption_key, &project_id, &config_path, sha)
                                .await;
                        pipeline_files.insert(key.clone(), config);
                    }
                    match &pipeline_files[&key] {
                        Ok(Some(config)) => match &workflow {
                            Some(name) => {
                                vec![(Some(name.clone()), config.triggers(Some(name)).cloned())]
                            }
                            // No default workflow: every workflow is a
                            // candidate, matched on its own `on`.
                            None if config.workflow_names().len() > 1 => config
                                .workflow_names()
                                .into_iter()
                                .map(|name| {
                                    (Some(name.to_string()), config.triggers(Some(name)).cloned())
                                })
                                .collect(),
                            None => vec![(None, config.triggers(None).cloned())],
                        },
                        Ok(None) => vec![(workflow.clone(), None)],
                        // A pipeline that picks a workflow builds from a v2
                        // file, whose `on` may be far narrower than its
                        // trigger settings. Skip it and fail the delivery
                        // once every other pipeline has had its chance, so
                        // the retry builds it without guessing.
                        Err(error) if workflow.is_some() => {
                            warn!(
                                pipeline_id = %pipeline_id,
                                error = %error,
                                "could not read the pipeline file for a pipeline with a workflow; the delivery will be retried"
                            );
                            deferred.get_or_insert_with(|| {
                                api_err(
                                    StatusCode::BAD_GATEWAY,
                                    "source_unavailable",
                                    format!(
                                        "Could not read the pipeline file to match its triggers: {error}"
                                    ),
                                )
                            });
                            continue;
                        }
                        Err(error) => {
                            warn!(
                                pipeline_id = %pipeline_id,
                                error = %error,
                                "could not read the pipeline file; its trigger settings apply"
                            );
                            vec![(None, None)]
                        }
                    }
                }
                None => vec![(workflow.clone(), None)],
            };

            for (workflow, file_on) in candidates {
                let ref_matches = match &file_on {
                    Some(on) => file_event.is_some_and(|event| on.matches_ref(event)),
                    None => trigger_config.should_trigger(event_type, branch, tag),
                };
                if !ref_matches {
                    info!(
                        pipeline_id = %pipeline_id,
                        event_type = %event_type,
                        branch = ?branch,
                        tag = ?tag,
                        from_file = file_on.is_some(),
                        "webhook event filtered by the pipeline triggers, skipping pipeline"
                    );
                    continue;
                }
                // A build without a commit cannot check out anything, for example
                // a deleted branch.
                if commit_sha.is_none_or(str::is_empty) {
                    warn!(
                        pipeline_id = %pipeline_id,
                        event_type = %event_type,
                        "webhook payload has no commit_sha; skipping build creation"
                    );
                    continue;
                }
                let has_path_filters = match &file_on {
                    Some(on) => on.has_path_filters(),
                    None => trigger_config.has_path_filters(),
                };
                if tag.is_none() && has_path_filters {
                    let changed_files = match &trigger.changes {
                        ChangeSet::Unknown => None,
                        ChangeSet::Files(files) => Some(*files),
                        ChangeSet::Compare { base, head } => {
                            if compared_files.is_none() {
                                compared_files = Some(
                                    crate::integrations::changed_files(
                                        pool,
                                        encryption_key,
                                        &repository_id,
                                        base,
                                        head,
                                    )
                                    .await,
                                );
                            }
                            compared_files.as_ref().and_then(Option::as_deref)
                        }
                    };
                    let paths_match = match &file_on {
                        Some(on) => on.paths_match(changed_files),
                        None => trigger_config.paths_match(changed_files),
                    };
                    if !paths_match {
                        info!(
                            pipeline_id = %pipeline_id,
                            event_type = %event_type,
                            "no changed file matches the pipeline path filters, skipping pipeline"
                        );
                        continue;
                    }
                }

                let build_id = Uuid::new_v4().to_string();
                let file = sha.and_then(|_| {
                    let key = (project_id.clone(), config_path.trim().to_string());
                    pipeline_files
                        .get(&key)
                        .and_then(|config| config.as_ref().ok())
                        .and_then(Option::as_ref)
                });
                // A reference the library cannot satisfy still queues the build, which
                // then fails with the reason when it asks for signing.
                let (binding, binding_error) = match workflow_binding(
                    pool,
                    &project_id,
                    &pipeline_id,
                    file,
                    workflow.as_deref(),
                    None,
                )
                .await
                {
                    Ok(binding) => (binding, None),
                    Err(message) => (Default::default(), Some(message)),
                };
                let approval_required = binding
                    .approval_required
                    .unwrap_or_else(|| approval_policy.applies_to(&canonical_event));

                let mut config_snapshot = create_config_snapshot(
                    &config_path,
                    &execution_config,
                    timeout_minutes,
                    "webhook",
                    commit_sha,
                    branch,
                    (&repository_id, &repo_url),
                );
                set_snapshot_workflow_name(&mut config_snapshot, workflow.as_deref());
                binding.write_to(&mut config_snapshot);
                if let Some(message) = &binding_error {
                    config_snapshot["signing_error"] = serde_json::json!(message);
                }

                let snapshot_str = config_snapshot.to_string();
                let inserted = insert_build_with_retry(
                    pool,
                    &BuildInsertBinds {
                        build_id: &build_id,
                        project_id: &project_id,
                        pipeline_id: &pipeline_id,
                        actor,
                        event_type: Some(event_type),
                        trigger_ref,
                        commit_sha,
                        branch,
                        changelog: None,
                        config_snapshot: &snapshot_str,
                        webhook_id: Some(webhook_id),
                        now,
                        trigger_type: "webhook",
                        source_build_id: None,
                        cancel_previous: concurrency.cancel_previous,
                        approval_required,
                    },
                )
                .await?;
                if !inserted {
                    warn!(
                        project_id = %project_id,
                        pipeline_id = %pipeline_id,
                        "skipping webhook build because it already exists or the project source changed"
                    );
                    continue;
                }

                let build_number = fetch_build_number(pool, &build_id).await?;

                // Insert initial build event
                sqlx::query(
                "INSERT INTO build_events (id, build_id, from_status, to_status, actor, reason, created_at) \
                 VALUES (?1, ?2, NULL, 'queued', ?3, ?4, ?5)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&build_id)
            .bind(actor)
            .bind(initial_event_reason(&format!("webhook: {event_type}"), approval_required))
            .bind(now)
            .execute(pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to insert build event");
                api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to record build event")
            })?;

                if approval_required {
                    announce_pending_approval(pool, encryption_key, &build_id, None).await;
                }

                info!(
                    build_id = %build_id,
                    build_number = build_number,
                    project_id = %project_id,
                    pipeline_id = %pipeline_id,
                    approval_required,
                    "webhook-triggered build created"
                );

                created_builds.push(Build {
                    release_outcome: None,
                    commit_title: None,
                    commit_author: None,
                    version_name: None,
                    version_code: None,
                    superseded_by: None,
                    id: build_id,
                    project_id: project_id.clone(),
                    pipeline_id: pipeline_id.clone(),
                    build_number,
                    status: "queued".to_string(),
                    runner_policy_block_reason,
                    trigger_type: "webhook".to_string(),
                    trigger_actor: actor.map(String::from),
                    trigger_token_id: crate::session::current_grant().map(|g| g.id.clone()),
                    trigger_token_name: crate::session::current_grant().map(|g| g.name.clone()),
                    trigger_event: Some(event_type.to_string()),
                    trigger_ref: trigger_ref.map(String::from),
                    commit_sha: commit_sha.map(String::from),
                    branch: branch.map(String::from),
                    changelog: None,
                    store_notes: None,
                    source_build_id: None,
                    retry_steps: None,
                    approval: pending_approval(approval_required, now),
                    workflow: snapshot_workflow(&config_snapshot),
                    rehearsal: false,
                    config_snapshot,
                    runner_id: None,
                    context: None,
                    step_results: None,
                    exit_code: None,
                    queued_at: now,
                    started_at: None,
                    finished_at: None,
                    created_at: now,
                    updated_at: now,
                });
            }
        }
    }

    if let Some(error) = deferred {
        return Err(error);
    }
    Ok(created_builds)
}

/// Start a build for a due cron schedule. Returns the new build's ID.
pub async fn create_scheduled_build(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    pipeline_id: &str,
    schedule: &ScheduleTrigger,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    let row = sqlx::query(
        "SELECT pl.project_id, pl.config_path, pl.execution_config, \
                pl.concurrency, pl.timeout_minutes, pl.approval_policy, pl.workflow, \
                p.repository_id, p.default_branch \
         FROM pipelines pl JOIN projects p ON p.id = pl.project_id \
         WHERE pl.id = ?1 AND pl.enabled = 1",
    )
    .bind(pipeline_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to fetch scheduled pipeline");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch pipeline",
        )
    })?
    .ok_or_else(|| {
        api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Pipeline not found or disabled",
        )
    })?;

    let project_id: String = row.get("project_id");
    let repository_id: String = row
        .get::<Option<String>, _>("repository_id")
        .ok_or_else(|| {
            api_err(
                StatusCode::CONFLICT,
                "source_not_configured",
                "Project is not linked to a source repository",
            )
        })?;
    let branch = normalize_optional(schedule.branch.clone())
        .or_else(|| normalize_optional(row.get::<Option<String>, _>("default_branch")))
        .ok_or_else(|| {
            api_err(
                StatusCode::CONFLICT,
                "invalid_input",
                "The schedule has no branch and the project has no default branch",
            )
        })?;
    let repo_url = resolve_repository_clone_url(pool, &repository_id)
        .await?
        .ok_or_else(|| {
            api_err(
                StatusCode::CONFLICT,
                "source_unresolvable",
                "Project source repository could not be resolved",
            )
        })?;
    let commit_sha =
        crate::integrations::resolve_branch_commit(pool, encryption_key, &repository_id, &branch)
            .await?;

    let execution_config = parse_execution_config(
        &row.try_get::<String, _>("execution_config")
            .unwrap_or_else(|_| "{}".to_string()),
    );
    let concurrency: ConcurrencyPolicy =
        serde_json::from_str(&row.get::<String, _>("concurrency")).unwrap_or_default();
    let (timeout_minutes, approval_policy) = pipeline_gates(&row);
    let config_path: String = row.get("config_path");
    let workflow: Option<String> = row.try_get("workflow").ok().flatten();
    // The workflow's signing identities and publish settings, as for a
    // webhook build: a reference the library cannot satisfy still queues
    // the build, which then fails with the reason when it asks for signing.
    let file = match crate::repository_workflows::load_pipeline_file(
        pool,
        encryption_key,
        &project_id,
        &config_path,
        Some(&commit_sha),
    )
    .await
    {
        Ok(Some(crate::repository_workflows::PipelineFile::Parsed { config, .. })) => Some(config),
        _ => None,
    };
    let (binding, binding_error) = match workflow_binding(
        pool,
        &project_id,
        pipeline_id,
        file.as_deref(),
        workflow.as_deref(),
        None,
    )
    .await
    {
        Ok(binding) => (binding, None),
        Err(message) => (Default::default(), Some(message)),
    };
    let approval_required = binding
        .approval_required
        .unwrap_or_else(|| approval_policy.applies_to("schedule"));
    let mut config_snapshot = create_config_snapshot(
        &config_path,
        &execution_config,
        timeout_minutes,
        "schedule",
        Some(&commit_sha),
        Some(&branch),
        (&repository_id, &repo_url),
    );
    set_snapshot_workflow_name(&mut config_snapshot, workflow.as_deref());
    binding.write_to(&mut config_snapshot);
    if let Some(message) = &binding_error {
        config_snapshot["signing_error"] = serde_json::json!(message);
    }

    let now = now_unix();
    let build_id = Uuid::new_v4().to_string();
    let actor = format!("schedule: {}", schedule.cron.trim());
    let inserted = insert_build_with_retry(
        pool,
        &BuildInsertBinds {
            build_id: &build_id,
            project_id: &project_id,
            pipeline_id,
            actor: Some(&actor),
            event_type: Some("schedule"),
            trigger_ref: Some(&branch),
            commit_sha: Some(&commit_sha),
            branch: Some(&branch),
            changelog: None,
            config_snapshot: &config_snapshot.to_string(),
            webhook_id: None,
            now,
            trigger_type: "schedule",
            source_build_id: None,
            cancel_previous: concurrency.cancel_previous,
            approval_required,
        },
    )
    .await?;
    if !inserted {
        return Err(api_err(
            StatusCode::CONFLICT,
            "source_changed",
            "The project source changed while the scheduled build was being created",
        ));
    }

    sqlx::query(
        "INSERT INTO build_events (id, build_id, from_status, to_status, actor, reason, created_at) \
         VALUES (?1, ?2, NULL, 'queued', ?3, ?4, ?5)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&build_id)
    .bind(&actor)
    .bind(initial_event_reason("scheduled", approval_required))
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to insert scheduled build event");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to record build event")
    })?;

    if approval_required {
        announce_pending_approval(pool, encryption_key, &build_id, None).await;
    }
    Ok(build_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool(
        trigger_config: &str,
        approval_policy: &str,
        timeout_minutes: i64,
    ) -> sqlx::SqlitePool {
        let pool = crate::store::test_db::pool().await;
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u1', 'lead@example.com', 'sub', 'owner', 0, 0)",
            "INSERT INTO integrations (id, provider, auth_mode, created_by, created_at, updated_at) \
             VALUES ('i1', 'github', 'github_app', 'u1', 0, 0)",
            "INSERT INTO integration_installations (id, integration_id, external_id, account_name, created_at, updated_at) \
             VALUES ('inst1', 'i1', '42', 'acme', 0, 0)",
            "INSERT INTO integration_repositories (id, installation_id, external_id, full_name, created_at, updated_at) \
             VALUES ('r1', 'inst1', '7', 'acme/app', 0, 0)",
            "INSERT INTO projects (id, name, repository_id, created_by, created_at, updated_at) \
             VALUES ('p1', 'App', 'r1', 'u1', 0, 0)",
            "INSERT INTO runners (id, name, token_hash, status, labels, created_at, updated_at) \
             VALUES ('run1', 'mac', 'hash', 'online', '[\"macos\"]', 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO pipelines (id, project_id, name, trigger_config, approval_policy, timeout_minutes, created_at, updated_at) \
             VALUES ('pl1', 'p1', 'release', ?1, ?2, ?3, 0, 0)",
        )
        .bind(trigger_config)
        .bind(approval_policy)
        .bind(timeout_minutes)
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    async fn deliver(
        pool: &sqlx::SqlitePool,
        delivery: &str,
        branch: Option<&str>,
        tag: Option<&str>,
        changes: ChangeSet<'_>,
    ) -> Vec<Build> {
        let webhook_id = format!("wh-{delivery}");
        sqlx::query(
            "INSERT INTO integration_webhooks (id, integration_id, provider_delivery_id, event_type, payload, received_at) \
             VALUES (?1, 'i1', ?2, 'push', '{}', 0)",
        )
        .bind(&webhook_id)
        .bind(delivery)
        .execute(pool)
        .await
        .unwrap();
        trigger_build_from_webhook(
            pool,
            &[0; 32],
            &WebhookBuildTrigger {
                webhook_id: &webhook_id,
                integration_id: "i1",
                repo_full_name: "acme/app",
                event_type: "push",
                branch,
                tag,
                target_branch: None,
                commit_sha: Some("abc123"),
                actor: Some("octocat"),
                changes,
            },
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn finished_build_keeps_the_runner_that_ran_it() {
        let pool = pool(r#"{"events":["push"],"branches":["main"]}"#, "{}", 60).await;
        let build = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown)
            .await
            .remove(0);
        assert!(
            crate::runners::claim_eligible_direct_runner_build(
                &pool,
                &build.id,
                "run1",
                "runner:run1",
                "hash"
            )
            .await
            .unwrap()
        );
        for status in [BuildStatus::Running, BuildStatus::Succeeded] {
            transition_build_with_results(
                &pool,
                &build.id,
                status,
                Some("runner:run1"),
                None,
                None,
            )
            .await
            .unwrap();
        }

        let runner_id: Option<String> =
            sqlx::query_scalar("SELECT runner_id FROM builds WHERE id = ?1")
                .bind(&build.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(runner_id, None, "a finished build revokes the runner");
        let row = sqlx::query(sqlx::AssertSqlSafe(build_list_query(
            "WHERE builds.id = ?1",
            "builds.created_at",
            1,
        )))
        .bind(&build.id)
        .bind(10)
        .bind(0)
        .fetch_one(&pool)
        .await
        .unwrap();
        let listed = row_to_build(&row);
        assert_eq!(
            listed
                .context
                .and_then(|context| context.runner_name)
                .as_deref(),
            Some("mac")
        );
    }

    #[tokio::test]
    async fn tag_build_waits_for_approval_before_a_runner_can_claim_it() {
        let pool = pool(
            r#"{"events":["push","tag_push"],"branches":["main"],"tags":["v*"]}"#,
            r#"{"required":true,"events":["tag_push"]}"#,
            60,
        )
        .await;

        // A branch push is not gated.
        let branch_builds = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await;
        assert_eq!(branch_builds.len(), 1);
        assert!(branch_builds[0].approval.is_none());

        // An unmatched tag does not build; a matching one waits.
        assert!(
            deliver(&pool, "d2", None, Some("nightly"), ChangeSet::Unknown)
                .await
                .is_empty()
        );
        let builds = deliver(&pool, "d3", None, Some("v1.4.0"), ChangeSet::Unknown).await;
        assert_eq!(builds.len(), 1);
        let build = &builds[0];
        assert_eq!(build.trigger_event.as_deref(), Some("tag_push"));
        assert_eq!(build.trigger_ref.as_deref(), Some("v1.4.0"));
        assert_eq!(
            build.approval.as_ref().map(|approval| approval.state),
            Some(BuildApprovalState::Pending)
        );

        assert!(
            !crate::runners::claim_eligible_direct_runner_build(
                &pool,
                &build.id,
                "run1",
                "runner:run1",
                "hash"
            )
            .await
            .unwrap(),
            "a runner must not claim a build waiting for approval"
        );

        let (status, reason) = record_build_approval(
            &pool,
            &build.id,
            "lead@example.com",
            BuildApprovalState::Approved,
            Some("ship it"),
            100,
        )
        .await
        .unwrap();
        assert_eq!(status, "queued");
        assert_eq!(reason, "approved by lead@example.com: ship it");
        assert!(
            crate::runners::claim_eligible_direct_runner_build(
                &pool,
                &build.id,
                "run1",
                "runner:run1",
                "hash"
            )
            .await
            .unwrap()
        );

        // A decision is final.
        let (status, _) = record_build_approval(
            &pool,
            &build.id,
            "lead@example.com",
            BuildApprovalState::Rejected,
            None,
            101,
        )
        .await
        .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn rejecting_cancels_the_build() {
        let pool = pool("{}", r#"{"required":true,"events":[]}"#, 60).await;
        let builds = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await;
        let (status, _) = record_build_approval(
            &pool,
            &builds[0].id,
            "lead@example.com",
            BuildApprovalState::Rejected,
            Some("wrong branch"),
            100,
        )
        .await
        .unwrap();
        assert_eq!(status, "canceled");
        let row = sqlx::query("SELECT * FROM builds WHERE id = ?1")
            .bind(&builds[0].id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let build = row_to_build(&row);
        assert_eq!(build.status, "canceled");
        assert_eq!(build.finished_at, Some(100));
        let approval = build.approval.unwrap();
        assert_eq!(approval.state, BuildApprovalState::Rejected);
        assert_eq!(approval.reason.as_deref(), Some("wrong branch"));
    }

    #[tokio::test]
    async fn path_filters_skip_pushes_that_change_nothing_relevant() {
        let pool = pool(
            r#"{"paths":["lib/**","pubspec.yaml"],"paths_ignore":["**/*.md"]}"#,
            "{}",
            60,
        )
        .await;
        let docs = ["README.md".to_string(), "lib/README.md".to_string()];
        assert!(
            deliver(&pool, "d1", Some("main"), None, ChangeSet::Files(&docs))
                .await
                .is_empty()
        );
        let code = ["lib/main.dart".to_string()];
        assert_eq!(
            deliver(&pool, "d2", Some("main"), None, ChangeSet::Files(&code))
                .await
                .len(),
            1
        );
        // Unknown change sets never suppress a build.
        assert_eq!(
            deliver(&pool, "d3", Some("main"), None, ChangeSet::Unknown)
                .await
                .len(),
            1
        );
    }

    #[tokio::test]
    async fn a_superseded_build_is_notified() {
        let pool = pool("{}", "{}", 60).await;
        sqlx::query(
            "UPDATE pipelines SET concurrency = '{\"cancel_previous\":true}'; \
             INSERT INTO notification_channels (id, name, channel_type, enabled, created_at, updated_at) \
             VALUES ('hook', 'hook', 'webhook', 1, 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let first = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await;
        deliver(&pool, "d2", Some("main"), None, ChangeSet::Unknown).await;

        crate::notification_dispatch::notify_due_builds(&pool)
            .await
            .unwrap();
        let notified: Vec<(Option<String>, String)> =
            sqlx::query_as("SELECT build_id, event_type FROM notification_deliveries")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            notified,
            [(Some(first[0].id.clone()), "canceled".to_string())]
        );
    }

    #[tokio::test]
    async fn a_20_minute_pipeline_times_out_at_20_minutes() {
        let pool = pool("{}", "{}", 20).await;
        let builds = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await;
        let build_id = &builds[0].id;
        assert_eq!(builds[0].config_snapshot["timeout_secs"], 1200);
        sqlx::query("UPDATE builds SET status = 'running', started_at = 1000 WHERE id = ?1")
            .bind(build_id)
            .execute(&pool)
            .await
            .unwrap();
        let scheduler = crate::scheduler::Scheduler::new(16);

        let early = crate::background::time_out_overdue_builds(&pool, &scheduler, 1000 + 1199)
            .await
            .unwrap();
        assert!(early.is_empty());
        let late = crate::background::time_out_overdue_builds(&pool, &scheduler, 1000 + 1200)
            .await
            .unwrap();
        assert_eq!(late, vec![build_id.clone()]);
        let status: String = sqlx::query_scalar("SELECT status FROM builds WHERE id = ?1")
            .bind(build_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(status, "timed_out");
    }

    #[tokio::test]
    async fn a_second_retry_of_the_same_upload_is_not_created() {
        let pool = pool("{}", "{}", 60).await;
        let source = &deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await[0];
        let snapshot = serde_json::json!({
            "repository_id": "r1",
            "retry_steps": ["publish-play", "publish-app-store"],
        })
        .to_string();
        let insert = |build_id: &'static str| BuildInsertBinds {
            build_id,
            project_id: "p1",
            pipeline_id: "pl1",
            actor: Some("lead@example.com"),
            event_type: Some("retry"),
            trigger_ref: None,
            commit_sha: None,
            branch: None,
            changelog: None,
            config_snapshot: &snapshot,
            webhook_id: None,
            now: 10,
            trigger_type: "manual",
            source_build_id: Some(&source.id),
            cancel_previous: false,
            approval_required: false,
        };

        assert!(
            execute_build_insert(&pool, "", &insert("retry1"))
                .await
                .unwrap()
        );
        assert!(
            !execute_build_insert(&pool, "", &insert("retry2"))
                .await
                .unwrap()
        );
        assert_eq!(
            crate::step_retry::active_retry(&pool, &source.id, &["publish-app-store".to_string()])
                .await
                .unwrap()
                .map(|(id, _)| id)
                .as_deref(),
            Some("retry1")
        );

        // Once the first retry has finished, the upload can be retried again.
        sqlx::query("UPDATE builds SET status = 'failed' WHERE id = 'retry1'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            execute_build_insert(&pool, "", &insert("retry2"))
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn manual_build_is_rejected_when_the_play_secret_is_missing() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        for statement in [
            "CREATE TABLE users (id TEXT PRIMARY KEY)",
            "CREATE TABLE projects (id TEXT PRIMARY KEY)",
            "CREATE TABLE pipelines (id TEXT PRIMARY KEY, project_id TEXT)",
            include_str!("../migrations/042_secrets.sql"),
            "CREATE TABLE project_store_connections (project_id TEXT, store TEXT, \
             service_account_secret TEXT, app_identifier TEXT)",
            include_str!("../migrations/043_pipeline_publish.sql"),
            "INSERT INTO projects VALUES ('p1')",
            "INSERT INTO pipelines VALUES ('pl1', 'p1')",
        ] {
            sqlx::raw_sql(statement).execute(&pool).await.unwrap();
        }
        require_google_play_secret(&pool, "p1", "pl1")
            .await
            .expect("no Google Play settings");

        sqlx::query(
            "INSERT INTO pipeline_publish_targets (id, pipeline_id, store, enabled, config, created_at, updated_at) \
             VALUES ('t1', 'pl1', 'google_play', 1, \
             '{\"enabled\":true,\"service_account_secret\":\"PLAY\",\"track\":\"internal\"}', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let (status, Json(error)) = require_google_play_secret(&pool, "p1", "pl1")
            .await
            .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(error.code, "publish_secret_missing");
        assert!(error.error.contains("PLAY"));

        sqlx::query(
            "INSERT INTO secrets (id, scope, name, value_encrypted, created_at, updated_at) \
             VALUES ('s1', 'instance', 'PLAY', 'ciphertext', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        require_google_play_secret(&pool, "p1", "pl1")
            .await
            .expect("secret is set");
    }

    async fn load_build(pool: &sqlx::SqlitePool, build_id: &str) -> Build {
        let row = sqlx::query("SELECT * FROM builds WHERE id = ?1")
            .bind(build_id)
            .fetch_one(pool)
            .await
            .unwrap();
        row_to_build(&row)
    }

    #[tokio::test]
    async fn a_pending_build_that_ends_is_no_longer_waiting_for_approval() {
        let pool = pool("{}", r#"{"required":true,"events":[]}"#, 60).await;
        sqlx::query("UPDATE pipelines SET concurrency = '{\"cancel_previous\":true}'")
            .execute(&pool)
            .await
            .unwrap();

        // User cancel.
        let canceled = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await;
        transition_build(&pool, &canceled[0].id, BuildStatus::Canceled, None, None)
            .await
            .unwrap();
        let build = load_build(&pool, &canceled[0].id).await;
        assert_eq!(build.status, "canceled");
        assert!(build.approval.is_none());

        // Superseded by a newer push to the same branch.
        let first = deliver(&pool, "d2", Some("main"), None, ChangeSet::Unknown).await;
        let second = deliver(&pool, "d3", Some("main"), None, ChangeSet::Unknown).await;
        let superseded = load_build(&pool, &first[0].id).await;
        assert_eq!(superseded.status, "canceled");
        assert!(superseded.approval.is_none());
        let replaced_by = superseded
            .superseded_by
            .expect("names the build that replaced it");
        assert_eq!(replaced_by.id, second[0].id);
        assert_eq!(replaced_by.build_number, second[0].build_number);
        assert_eq!(
            second[0].approval.as_ref().map(|approval| approval.state),
            Some(BuildApprovalState::Pending)
        );

        // Failed outside the build lifecycle, as the credential preflight does.
        sqlx::query("UPDATE builds SET status = 'failed' WHERE id = ?1")
            .bind(&second[0].id)
            .execute(&pool)
            .await
            .unwrap();
        assert!(load_build(&pool, &second[0].id).await.approval.is_none());
        // The request time stays, so a rerun of a gated build stays gated.
        let requested_at: Option<i64> =
            sqlx::query_scalar("SELECT approval_requested_at FROM builds WHERE id = ?1")
                .bind(&second[0].id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(requested_at.is_some());
    }

    #[tokio::test]
    async fn approval_requests_expire_after_the_policy_window() {
        let pool = pool("{}", r#"{"required":true,"events":[]}"#, 60).await;
        let scheduler = crate::scheduler::Scheduler::new(16);
        let mut events = scheduler.subscribe_events();
        let builds = deliver(&pool, "d1", Some("main"), None, ChangeSet::Unknown).await;
        let build_id = &builds[0].id;
        let requested_at = builds[0].approval.as_ref().unwrap().requested_at;
        let week = 7 * 24 * 3600;

        let early =
            crate::background::expire_pending_approvals(&pool, &scheduler, requested_at + week - 1)
                .await
                .unwrap();
        assert!(early.is_empty());
        let late =
            crate::background::expire_pending_approvals(&pool, &scheduler, requested_at + week)
                .await
                .unwrap();
        assert_eq!(late, vec![build_id.clone()]);
        let build = load_build(&pool, build_id).await;
        assert_eq!(build.status, "canceled");
        assert!(build.approval.is_none());
        let reason: Option<String> = sqlx::query_scalar(
            "SELECT reason FROM build_events WHERE build_id = ?1 AND to_status = 'canceled'",
        )
        .bind(build_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            reason.as_deref(),
            Some("approval request expired after 7 days")
        );
        let event = events.recv().await.unwrap();
        assert_eq!(event.build_id, *build_id);
        assert_eq!(event.to_status, "canceled");

        // A pipeline can shorten the window.
        sqlx::query(
            "UPDATE pipelines SET approval_policy = '{\"required\":true,\"expires_after_hours\":2}'",
        )
        .execute(&pool)
        .await
        .unwrap();
        let builds = deliver(&pool, "d2", Some("main"), None, ChangeSet::Unknown).await;
        let requested_at = builds[0].approval.as_ref().unwrap().requested_at;
        let expired =
            crate::background::expire_pending_approvals(&pool, &scheduler, requested_at + 7200)
                .await
                .unwrap();
        assert_eq!(expired, vec![builds[0].id.clone()]);
        let reason: Option<String> = sqlx::query_scalar(
            "SELECT reason FROM build_events WHERE build_id = ?1 AND to_status = 'canceled'",
        )
        .bind(&builds[0].id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            reason.as_deref(),
            Some("approval request expired after 2 hours")
        );
    }

    #[tokio::test]
    async fn build_search_matches_number_branch_commit_pipeline_and_project() {
        let pool = pool(r#"{"events":["push"]}"#, r#"{"required":false}"#, 60).await;
        for (id, number, branch, sha) in [
            ("b1", 12, Some("feature/stripe_v3"), Some("ABC1234def")),
            ("b2", 120, Some("main"), Some("0f0f0f0")),
            ("b3", 7, None, None),
        ] {
            sqlx::query(
                "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, branch, commit_sha, queued_at, created_at, updated_at) \
                 VALUES (?1, 'p1', 'pl1', ?2, 'queued', 'manual', ?3, ?4, 0, 0, 0)",
            )
            .bind(id)
            .bind(number)
            .bind(branch)
            .bind(sha)
            .execute(&pool)
            .await
            .unwrap();
        }

        async fn matches(pool: &sqlx::SqlitePool, query: &str) -> Vec<String> {
            let mut binds = Vec::new();
            let condition = build_search_condition(query, &mut binds);
            let sql = format!("SELECT id FROM builds WHERE {condition} ORDER BY id");
            let mut q = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql));
            for bind in &binds {
                q = q.bind(bind);
            }
            q.fetch_all(pool).await.unwrap()
        }

        assert_eq!(matches(&pool, "#12").await, ["b1"]);
        assert_eq!(matches(&pool, "120").await, ["b2"]);
        assert_eq!(matches(&pool, "STRIPE").await, ["b1"]);
        assert_eq!(matches(&pool, "abc123").await, ["b1"]);
        assert!(matches(&pool, "1234").await.is_empty());
        // `_` is literal, not a single-character wildcard.
        assert_eq!(matches(&pool, "stripe_v").await, ["b1"]);
        assert!(matches(&pool, "stripe%v").await.is_empty());
        // Pipeline and project names match every build in them.
        assert_eq!(matches(&pool, "relea").await, ["b1", "b2", "b3"]);
        assert_eq!(matches(&pool, "app").await, ["b1", "b2", "b3"]);
    }

    fn list_params() -> ListBuildsQuery {
        ListBuildsQuery {
            project_id: None,
            pipeline_id: None,
            status: None,
            branch: None,
            workflow: None,
            trigger: None,
            actor: None,
            commit_sha: None,
            mine: None,
            created_after: None,
            created_before: None,
            q: None,
            limit: None,
            offset: None,
            sort: None,
            direction: None,
        }
    }

    async fn insert_filter_builds(pool: &sqlx::SqlitePool) {
        sqlx::query(
            "INSERT INTO projects (id, name, created_by, created_at, updated_at) \
             VALUES ('p2', 'Other', 'u1', 0, 0)",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO pipelines (id, project_id, name, created_at, updated_at) \
             VALUES ('pl2', 'p2', 'nightly', 0, 0)",
        )
        .execute(pool)
        .await
        .unwrap();
        for (id, project, pipeline, number, trigger_type, event, actor, created_at) in [
            (
                "push",
                "p1",
                "pl1",
                1,
                "webhook",
                Some("push"),
                Some("octocat"),
                100,
            ),
            (
                "pr",
                "p1",
                "pl1",
                2,
                "webhook",
                Some("pull_request"),
                Some("hubot"),
                200,
            ),
            (
                "tag",
                "p1",
                "pl1",
                3,
                "webhook",
                Some("tag_push"),
                Some("octocat"),
                300,
            ),
            (
                "manual",
                "p1",
                "pl1",
                4,
                "manual",
                None,
                Some("lead@example.com"),
                400,
            ),
            (
                "rerun",
                "p1",
                "pl1",
                5,
                "manual",
                Some("rerun"),
                Some("lead@example.com"),
                500,
            ),
            (
                "nightly",
                "p2",
                "pl2",
                1,
                "schedule",
                Some("schedule"),
                None,
                600,
            ),
            (
                "hidden",
                "p2",
                "pl2",
                2,
                "webhook",
                Some("push"),
                Some("stranger"),
                700,
            ),
        ] {
            sqlx::query(
                "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, trigger_event, trigger_actor, queued_at, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, 'succeeded', ?5, ?6, ?7, ?8, ?8, ?8)",
            )
            .bind(id)
            .bind(project)
            .bind(pipeline)
            .bind(number)
            .bind(trigger_type)
            .bind(event)
            .bind(actor)
            .bind(created_at)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    async fn listed(
        pool: &sqlx::SqlitePool,
        params: &ListBuildsQuery,
        viewer: Option<&str>,
    ) -> Vec<String> {
        let (conditions, binds) = build_list_conditions(params, viewer).unwrap();
        let sql = format!(
            "SELECT id FROM builds {} ORDER BY created_at",
            where_sql(&conditions)
        );
        let mut q = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql));
        for bind in &binds {
            q = q.bind(bind);
        }
        q.fetch_all(pool).await.unwrap()
    }

    #[tokio::test]
    async fn mine_lists_own_builds_and_pinned_apps() {
        let pool = pool(r#"{"events":["push"]}"#, r#"{"required":false}"#, 60).await;
        insert_filter_builds(&pool).await;
        let mine = |user_id: &str, email: &str| {
            let (mut conditions, mut binds) = build_list_conditions(&list_params(), None).unwrap();
            push_mine_scope(user_id, email, &mut conditions, &mut binds);
            (conditions, binds)
        };
        let run = |(conditions, binds): (Vec<String>, Vec<String>)| {
            let pool = pool.clone();
            async move {
                let sql = format!(
                    "SELECT id FROM builds {} ORDER BY created_at",
                    where_sql(&conditions)
                );
                let mut q = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql));
                for bind in &binds {
                    q = q.bind(bind);
                }
                q.fetch_all(&pool).await.unwrap()
            }
        };

        assert_eq!(
            run(mine("u1", "lead@example.com")).await,
            ["manual", "rerun"]
        );
        sqlx::query(
            "INSERT INTO user_favorite_projects (user_id, project_id, created_at) \
             VALUES ('u1', 'p2', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            run(mine("u1", "lead@example.com")).await,
            ["manual", "rerun", "nightly", "hidden"]
        );
    }

    #[tokio::test]
    async fn builds_filter_by_trigger_kind() {
        let pool = pool(r#"{"events":["push"]}"#, r#"{"required":false}"#, 60).await;
        insert_filter_builds(&pool).await;
        let by = |trigger: &str| ListBuildsQuery {
            trigger: Some(trigger.to_string()),
            ..list_params()
        };

        assert_eq!(listed(&pool, &by("push"), None).await, ["push", "hidden"]);
        assert_eq!(listed(&pool, &by("pull_request"), None).await, ["pr"]);
        assert_eq!(listed(&pool, &by("tag_push"), None).await, ["tag"]);
        // A rerun is manual whatever its event says.
        assert_eq!(
            listed(&pool, &by("manual"), None).await,
            ["manual", "rerun"]
        );
        assert_eq!(listed(&pool, &by("schedule"), None).await, ["nightly"]);
        assert_eq!(
            listed(&pool, &by("schedule, pull_request,schedule"), None).await,
            ["pr", "nightly"]
        );
        assert!(listed(&pool, &by(" , "), None).await.is_empty());

        // GitLab builds store GitLab's event names.
        for (id, number, event) in [
            ("gl-push", 8, "Push Hook"),
            ("gl-mr", 9, "Merge Request Hook"),
        ] {
            sqlx::query(
                "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, trigger_event, queued_at, created_at, updated_at) \
                 VALUES (?1, 'p1', 'pl1', ?2, 'succeeded', 'webhook', ?3, 800, 800, 800)",
            )
            .bind(id)
            .bind(number)
            .bind(event)
            .execute(&pool)
            .await
            .unwrap();
        }
        assert_eq!(
            listed(&pool, &by("push"), None).await,
            ["push", "hidden", "gl-push"]
        );
        assert_eq!(
            listed(&pool, &by("pull_request"), None).await,
            ["pr", "gl-mr"]
        );

        let error = build_list_conditions(&by("push,cron"), None).unwrap_err();
        assert_eq!(error.0, StatusCode::BAD_REQUEST);
        assert!(error.1.error.contains("cron"), "{}", error.1.error);
    }

    #[tokio::test]
    async fn builds_filter_by_actor_and_creation_time() {
        let pool = pool(r#"{"events":["push"]}"#, r#"{"required":false}"#, 60).await;
        insert_filter_builds(&pool).await;

        let actor = ListBuildsQuery {
            actor: Some(" octocat ".to_string()),
            ..list_params()
        };
        assert_eq!(listed(&pool, &actor, None).await, ["push", "tag"]);

        // `created_after` is inclusive and `created_before` exclusive.
        let window = ListBuildsQuery {
            created_after: Some(200),
            created_before: Some(500),
            ..list_params()
        };
        assert_eq!(listed(&pool, &window, None).await, ["pr", "tag", "manual"]);

        let combined = ListBuildsQuery {
            trigger: Some("push,tag_push".to_string()),
            actor: Some("octocat".to_string()),
            created_after: Some(150),
            ..list_params()
        };
        assert_eq!(listed(&pool, &combined, None).await, ["tag"]);

        sqlx::query("UPDATE builds SET commit_sha = 'ABCDEF1234567890' WHERE id = 'push'")
            .execute(&pool)
            .await
            .unwrap();
        let by_commit = ListBuildsQuery {
            commit_sha: Some("abcdef1".to_string()),
            ..list_params()
        };
        assert_eq!(listed(&pool, &by_commit, None).await, ["push"]);
        for short_or_not_hex in ["abcdef", "abcdefg"] {
            let query = ListBuildsQuery {
                commit_sha: Some(short_or_not_hex.to_string()),
                ..list_params()
            };
            assert!(build_list_conditions(&query, None).is_err());
        }

        for invalid in [
            ListBuildsQuery {
                created_after: Some(500),
                created_before: Some(500),
                ..list_params()
            },
            ListBuildsQuery {
                created_before: Some(-1),
                ..list_params()
            },
            ListBuildsQuery {
                actor: Some("a".repeat(321)),
                ..list_params()
            },
        ] {
            let error = build_list_conditions(&invalid, None).unwrap_err();
            assert_eq!(error.0, StatusCode::BAD_REQUEST, "{}", error.1.error);
        }
    }

    #[tokio::test]
    async fn filters_and_actors_stay_inside_the_viewers_projects() {
        let pool = pool(r#"{"events":["push"]}"#, r#"{"required":false}"#, 60).await;
        insert_filter_builds(&pool).await;
        sqlx::query(
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u2', 'dev@example.com', 'sub2', 'developer', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO project_members (id, project_id, user_id, role, created_by, created_at, updated_at) \
             VALUES ('m1', 'p1', 'u2', 'developer', 'u1', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let push = ListBuildsQuery {
            trigger: Some("push".to_string()),
            ..list_params()
        };
        assert_eq!(listed(&pool, &push, Some("u2")).await, ["push"]);
        let stranger = ListBuildsQuery {
            actor: Some("stranger".to_string()),
            ..list_params()
        };
        assert!(listed(&pool, &stranger, Some("u2")).await.is_empty());

        let all = ListBuildActorsQuery {
            project_id: None,
            q: None,
            limit: None,
        };
        assert_eq!(
            query_build_actors(&pool, &all, None).await.unwrap(),
            ["stranger", "lead@example.com", "octocat", "hubot"]
        );
        assert_eq!(
            query_build_actors(&pool, &all, Some("u2")).await.unwrap(),
            ["lead@example.com", "octocat", "hubot"]
        );
        let search = ListBuildActorsQuery {
            project_id: Some("p1".to_string()),
            q: Some("OCTO".to_string()),
            limit: Some(5),
        };
        assert_eq!(
            query_build_actors(&pool, &search, None).await.unwrap(),
            ["octocat"]
        );
    }

    /// The query plan of the handler's real page query for `params`.
    async fn page_plan(pool: &sqlx::SqlitePool, params: &ListBuildsQuery) -> Vec<String> {
        let (conditions, binds) = build_list_conditions(params, None).unwrap();
        let order_by = build_order_clause(None, None).unwrap();
        let sql = format!(
            "EXPLAIN QUERY PLAN {}",
            build_list_query(&where_sql(&conditions), &order_by, binds.len())
        );
        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
        for bind in &binds {
            query = query.bind(bind);
        }
        let rows = query
            .bind(20_i64)
            .bind(0_i64)
            .fetch_all(pool)
            .await
            .unwrap();
        rows.iter().map(|row| row.get("detail")).collect()
    }

    #[tokio::test]
    async fn builds_pages_read_an_index_in_page_order() {
        let pool = pool(r#"{"events":["push"]}"#, r#"{"required":false}"#, 60).await;
        for (params, index) in [
            (list_params(), "idx_builds_created_at"),
            (
                ListBuildsQuery {
                    trigger: Some("manual".to_string()),
                    ..list_params()
                },
                "idx_builds_trigger_type",
            ),
            (
                ListBuildsQuery {
                    actor: Some("octocat".to_string()),
                    ..list_params()
                },
                "idx_builds_trigger_actor",
            ),
        ] {
            let plan = page_plan(&pool, &params).await;
            assert!(
                plan.iter().any(|detail| detail.contains(index)),
                "{index}: {plan:?}"
            );
            assert!(
                !plan.iter().any(|detail| detail.contains("TEMP B-TREE")),
                "{index} sorts the whole set: {plan:?}"
            );
        }
    }

    /// A local repository with the given files committed on `main`, linked
    /// to project `p1` through a local Git source. Returns the commit.
    fn commit_files(repo: &std::path::Path, files: &[(&str, &str)]) -> String {
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .arg("-C")
                .arg(repo)
                .args(["-c", "user.name=Oore", "-c", "user.email=oore@example.com"])
                .args(args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            String::from_utf8(output.stdout).unwrap().trim().to_string()
        };
        if !repo.join(".git").exists() {
            git(&["init", "-q", "-b", "main"]);
        }
        for (path, contents) in files {
            std::fs::write(repo.join(path), contents).unwrap();
        }
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "change"]);
        git(&["rev-parse", "HEAD"])
    }

    async fn local_pool(repo: &std::path::Path) -> sqlx::SqlitePool {
        let pool = crate::store::test_db::pool().await;
        let repo = repo.to_str().unwrap();
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u1', 'lead@example.com', 'sub', 'owner', 0, 0)",
            "INSERT INTO integrations (id, provider, host_url, auth_mode, created_by, created_at, updated_at) \
             VALUES ('i1', 'local_git', 'local://filesystem', 'local_path', 'u1', 0, 0)",
            "INSERT INTO integration_installations (id, integration_id, external_id, account_name, created_at, updated_at) \
             VALUES ('inst1', 'i1', ?1, 'local', 0, 0)",
            "INSERT INTO integration_repositories (id, installation_id, external_id, full_name, default_branch, html_url, created_at, updated_at) \
             VALUES ('r1', 'inst1', ?1, 'app', 'main', ?1, 0, 0)",
            "INSERT INTO projects (id, name, repository_id, created_by, created_at, updated_at) \
             VALUES ('p1', 'App', 'r1', 'u1', 0, 0)",
        ] {
            sqlx::query(statement)
                .bind(repo)
                .execute(&pool)
                .await
                .unwrap();
        }
        pool
    }

    async fn add_pipeline(
        pool: &sqlx::SqlitePool,
        id: &str,
        workflow: Option<&str>,
        trigger_config: &str,
    ) {
        sqlx::query(
            "INSERT INTO pipelines (id, project_id, name, config_path, trigger_config, workflow, created_at, updated_at) \
             VALUES (?1, 'p1', ?1, '.oore.yaml', ?2, ?3, 0, 0)",
        )
        .bind(id)
        .bind(trigger_config)
        .bind(workflow)
        .execute(pool)
        .await
        .unwrap();
    }

    struct Revision<'a> {
        event_type: &'a str,
        branch: Option<&'a str>,
        tag: Option<&'a str>,
        target_branch: Option<&'a str>,
        changes: ChangeSet<'a>,
    }

    /// Pipelines that build `revision` of `commit`, sorted.
    async fn built(pool: &sqlx::SqlitePool, commit: &str, revision: Revision<'_>) -> Vec<String> {
        let webhook_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO integration_webhooks (id, integration_id, provider_delivery_id, event_type, payload, received_at) \
             VALUES (?1, 'i1', ?1, ?2, '{}', 0)",
        )
        .bind(&webhook_id)
        .bind(revision.event_type)
        .execute(pool)
        .await
        .unwrap();
        let builds = trigger_build_from_webhook(
            pool,
            &[0; 32],
            &WebhookBuildTrigger {
                webhook_id: &webhook_id,
                integration_id: "i1",
                repo_full_name: "app",
                event_type: revision.event_type,
                branch: revision.branch,
                tag: revision.tag,
                target_branch: revision.target_branch,
                commit_sha: Some(commit),
                actor: Some("octocat"),
                changes: revision.changes,
            },
        )
        .await
        .unwrap();
        let mut pipelines = builds
            .iter()
            .map(|build| {
                let workflow = build
                    .config_snapshot
                    .get("workflow")
                    .and_then(|v| v.as_str());
                match workflow {
                    Some(workflow) => format!("{}:{workflow}", build.pipeline_id),
                    None => build.pipeline_id.clone(),
                }
            })
            .collect::<Vec<_>>();
        pipelines.sort();
        pipelines
    }

    const V2_FILE: &str = "version: 2\ntargets:\n  android:\n    build: flutter build apk\nworkflows:\n  adhoc:\n    on:\n      pull_request: { branches: [main] }\n  release:\n    on:\n      push: { branches: [main] }\n      tag: v*\n      paths: [lib/]\n";
    const PUSH_TO_MAIN: &str = r#"{"events":["push"],"branches":["main"]}"#;

    #[tokio::test]
    async fn a_v2_file_on_decides_which_workflows_build() {
        let repo = tempfile::tempdir().unwrap();
        let commit = commit_files(repo.path(), &[(".oore.yaml", V2_FILE)]);
        let pool = local_pool(repo.path()).await;
        // The UI triggers say nothing about pull requests or tags; the file
        // decides for pipelines that pick a workflow.
        add_pipeline(&pool, "adhoc", Some("adhoc"), PUSH_TO_MAIN).await;
        add_pipeline(&pool, "release", Some("release"), PUSH_TO_MAIN).await;
        // No default workflow: every workflow whose `on` matches builds.
        add_pipeline(&pool, "fanout", None, PUSH_TO_MAIN).await;

        let pull_request = |target_branch| Revision {
            event_type: "pull_request",
            branch: Some("feature/login"),
            tag: None,
            target_branch,
            changes: ChangeSet::Unknown,
        };
        assert_eq!(
            built(&pool, &commit, pull_request(Some("main"))).await,
            ["adhoc:adhoc", "fanout:adhoc"]
        );
        assert!(
            built(&pool, &commit, pull_request(Some("develop")))
                .await
                .is_empty()
        );

        let tag = |tag| Revision {
            event_type: "push",
            branch: None,
            tag: Some(tag),
            target_branch: None,
            changes: ChangeSet::Unknown,
        };
        assert_eq!(
            built(&pool, &commit, tag("v1.2.0")).await,
            ["fanout:release", "release:release"]
        );
        assert!(built(&pool, &commit, tag("nightly")).await.is_empty());

        fn push<'a>(branch: &'a str, changed: &'a [String]) -> Revision<'a> {
            Revision {
                event_type: "push",
                branch: Some(branch),
                tag: None,
                target_branch: None,
                changes: ChangeSet::Files(changed),
            }
        }
        let lib = ["lib/main.dart".to_string()];
        let docs = ["README.md".to_string()];
        assert_eq!(
            built(&pool, &commit, push("main", &lib)).await,
            ["fanout:release", "release:release"]
        );
        // `on.paths` filters the release workflow.
        assert!(built(&pool, &commit, push("main", &docs)).await.is_empty());
        assert!(
            built(&pool, &commit, push("feature/x", &lib))
                .await
                .is_empty()
        );
    }

    #[tokio::test]
    async fn fan_out_workflows_without_on_follow_the_trigger_settings() {
        let repo = tempfile::tempdir().unwrap();
        let commit = commit_files(
            repo.path(),
            &[(
                ".oore.yaml",
                "version: 2\ntargets:\n  android:\n    build: flutter build apk\nworkflows:\n  adhoc: {}\n  release:\n    on:\n      tag: v*\n",
            )],
        );
        let pool = local_pool(repo.path()).await;
        add_pipeline(&pool, "pl1", None, PUSH_TO_MAIN).await;
        let push = Revision {
            event_type: "push",
            branch: Some("main"),
            tag: None,
            target_branch: None,
            changes: ChangeSet::Unknown,
        };
        assert_eq!(built(&pool, &commit, push).await, ["pl1:adhoc"]);
        let tag = Revision {
            event_type: "push",
            branch: None,
            tag: Some("v2.0.0"),
            target_branch: None,
            changes: ChangeSet::Unknown,
        };
        assert_eq!(built(&pool, &commit, tag).await, ["pl1:release"]);
    }

    #[tokio::test]
    async fn v1_and_missing_files_keep_the_trigger_settings() {
        let repo = tempfile::tempdir().unwrap();
        let without_file = commit_files(repo.path(), &[("README.md", "app")]);
        let v1 = commit_files(
            repo.path(),
            &[(".oore.yaml", "version: 1\nplatforms: [android]\n")],
        );
        let v2_without_on = commit_files(
            repo.path(),
            &[(
                ".oore.yaml",
                "version: 2\ntargets:\n  android:\n    build: flutter build apk\n",
            )],
        );
        let invalid = commit_files(repo.path(), &[(".oore.yaml", "version: 2\nnope: 1\n")]);
        let pool = local_pool(repo.path()).await;
        add_pipeline(&pool, "pl1", None, PUSH_TO_MAIN).await;

        for commit in [&without_file, &v1, &v2_without_on, &invalid] {
            let push = |branch| Revision {
                event_type: "push",
                branch: Some(branch),
                tag: None,
                target_branch: None,
                changes: ChangeSet::Unknown,
            };
            assert_eq!(built(&pool, commit, push("main")).await, ["pl1"]);
            assert!(built(&pool, commit, push("develop")).await.is_empty());
            let pull_request = Revision {
                event_type: "pull_request",
                branch: Some("main"),
                tag: None,
                target_branch: Some("main"),
                changes: ChangeSet::Unknown,
            };
            assert!(built(&pool, commit, pull_request).await.is_empty());
        }
    }

    #[tokio::test]
    async fn an_explicit_config_path_is_read_for_its_on() {
        let repo = tempfile::tempdir().unwrap();
        std::fs::create_dir(repo.path().join(".oore")).unwrap();
        let commit = commit_files(
            repo.path(),
            &[(
                ".oore/release.yaml",
                "version: 2\ntargets:\n  android:\n    build: flutter build apk\non:\n  tag: v*\n",
            )],
        );
        let pool = local_pool(repo.path()).await;
        add_pipeline(&pool, "pl1", None, PUSH_TO_MAIN).await;
        sqlx::query("UPDATE pipelines SET config_path = '.oore/release.yaml'")
            .execute(&pool)
            .await
            .unwrap();
        let push = Revision {
            event_type: "push",
            branch: Some("main"),
            tag: None,
            target_branch: None,
            changes: ChangeSet::Unknown,
        };
        assert!(built(&pool, &commit, push).await.is_empty());
        let tag = Revision {
            event_type: "push",
            branch: None,
            tag: Some("v3"),
            target_branch: None,
            changes: ChangeSet::Unknown,
        };
        assert_eq!(built(&pool, &commit, tag).await, ["pl1"]);
    }
}
