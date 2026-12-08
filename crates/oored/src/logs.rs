use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use oore_contract::{
    ApiError, AppendBuildLogsRequest, AppendBuildLogsResponse, BuildLogChunk, BuildLogsResponse,
    StreamTokenResponse,
};
use serde::Deserialize;
use sqlx::{QueryBuilder, Row, Sqlite};
use tokio::sync::broadcast;
use tokio_stream::Stream;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::extractors::AuthUser;
use crate::project_rbac::{
    ProjectPermission, require_project_permission, resolve_effective_project_role,
};
use crate::runners::RunnerAuth;
use crate::scheduler::{BuildLogEvent, BuildStateEvent};
use crate::session::{AuthSource, SessionInfo};
use crate::token::{generate_token, hash_token};
use crate::util::{api_err, now_unix};

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

/// Maximum number of log lines stored per build.
const MAX_LOG_LINES_PER_BUILD: i64 = 10_000;

/// Lines kept from the start of an oversized log. Past the cap the lines
/// after these are dropped oldest first, so the end of the log, where the
/// error usually is, always survives. The first dropped line becomes a marker
/// saying how much is missing.
const LOG_HEAD_LINES: i64 = 1_000;

/// Maximum content length per log line in bytes.
const MAX_LINE_BYTES: usize = 4096;

fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }

    let mut boundary = max_bytes.min(input.len());
    while boundary > 0 && !input.is_char_boundary(boundary) {
        boundary -= 1;
    }

    &input[..boundary]
}

/// Credential and project authorization revalidation cadence.
const SSE_AUTHORIZATION_CHECK_INTERVAL: Duration = Duration::from_secs(1);

/// Recovery polling for receiver lag, restarts, and out-of-band database writes.
const SSE_RECOVERY_INTERVAL: Duration = Duration::from_secs(15);

const SSE_LOG_PAGE_SIZE: i64 = 500;

/// Streaming token TTL: 5 minutes.
const STREAM_TOKEN_TTL_SECS: i64 = 300;

const MAX_OUTSTANDING_STREAM_TOKENS: usize = 256;
const MAX_OUTSTANDING_STREAM_TOKENS_PER_USER: usize = 16;
const MAX_OUTSTANDING_STREAM_TOKENS_PER_BUILD: usize = 32;
/// Live log streams per caller: per API token, or per person for browser
/// and CLI sign-ins.
pub(crate) const MAX_ACTIVE_STREAMS_PER_USER: usize = 4;
/// Live log streams of one person across their sign-ins and tokens.
pub(crate) const MAX_ACTIVE_STREAMS_PER_PERSON: usize = 12;
const MAX_ACTIVE_STREAMS_PER_BUILD: usize = 16;
const MAX_ACTIVE_STREAMS_GLOBAL: usize = 128;

// ── Stream token store ─────────────────────────────────────────

/// Entry for a short-lived streaming token.
#[derive(Clone)]
pub(crate) struct StreamAuthorization {
    pub(crate) user_id: String,
    pub(crate) credential_hash: String,
    pub(crate) auth_source: AuthSource,
    pub(crate) expires_at: i64,
}

#[derive(Clone)]
struct StreamTokenEntry {
    authorization: StreamAuthorization,
    build_id: String,
}

#[derive(Default)]
struct StreamState {
    tokens: HashMap<String, StreamTokenEntry>,
    active_by_user: HashMap<String, usize>,
    active_by_key: HashMap<String, usize>,
    active_by_build: HashMap<String, usize>,
    active_total: usize,
}

/// In-memory store for short-lived SSE streaming tokens.
///
/// These tokens are exchanged from full session tokens before opening an
/// EventSource connection, so the long-lived session token never appears
/// in URL query strings.
pub struct StreamTokenStore {
    state: Arc<Mutex<StreamState>>,
}

impl StreamTokenStore {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(StreamState::default())),
        }
    }

    /// Create a short-lived streaming token derived from a validated session.
    /// Returns the plaintext token and deadline (the store keeps the hash).
    pub fn create(
        &self,
        session: &SessionInfo,
        credential_hash: String,
        build_id: &str,
    ) -> Option<(String, i64)> {
        let now = now_unix();
        let expires_at = (now + STREAM_TOKEN_TTL_SECS).min(session.expires_at);
        let mut state = self.lock();
        state
            .tokens
            .retain(|_, entry| entry.authorization.expires_at > now);

        let replace = state.tokens.iter().find_map(|(hash, entry)| {
            (entry.authorization.user_id == session.user_id && entry.build_id == build_id)
                .then(|| hash.clone())
        });
        if replace.is_none() {
            let user_tokens = state
                .tokens
                .values()
                .filter(|entry| entry.authorization.user_id == session.user_id)
                .count();
            let build_tokens = state
                .tokens
                .values()
                .filter(|entry| entry.build_id == build_id)
                .count();
            if state.tokens.len() >= MAX_OUTSTANDING_STREAM_TOKENS
                || user_tokens >= MAX_OUTSTANDING_STREAM_TOKENS_PER_USER
                || build_tokens >= MAX_OUTSTANDING_STREAM_TOKENS_PER_BUILD
            {
                return None;
            }
        }
        if let Some(hash) = replace {
            state.tokens.remove(&hash);
        }

        let token = generate_token();
        state.tokens.insert(
            hash_token(&token),
            StreamTokenEntry {
                authorization: StreamAuthorization {
                    user_id: session.user_id.clone(),
                    credential_hash,
                    auth_source: session.auth_source.clone(),
                    expires_at,
                },
                build_id: build_id.to_string(),
            },
        );
        Some((token, expires_at))
    }

    /// Consume a streaming token. Each capability admits at most one stream.
    fn consume(&self, token: &str) -> Option<StreamTokenEntry> {
        let hashed = hash_token(token);
        let now = now_unix();
        let mut state = self.lock();
        state
            .tokens
            .remove(&hashed)
            .filter(|entry| entry.authorization.expires_at > now)
    }

    fn acquire(
        &self,
        user_id: &str,
        limit_key: &str,
        build_id: &str,
    ) -> Result<StreamAdmission, ()> {
        let mut state = self.lock();
        if state.active_total >= MAX_ACTIVE_STREAMS_GLOBAL
            || state.active_by_key.get(limit_key).copied().unwrap_or(0)
                >= MAX_ACTIVE_STREAMS_PER_USER
            || state.active_by_user.get(user_id).copied().unwrap_or(0)
                >= MAX_ACTIVE_STREAMS_PER_PERSON
            || state.active_by_build.get(build_id).copied().unwrap_or(0)
                >= MAX_ACTIVE_STREAMS_PER_BUILD
        {
            return Err(());
        }

        state.active_total += 1;
        *state.active_by_user.entry(user_id.to_string()).or_default() += 1;
        *state
            .active_by_key
            .entry(limit_key.to_string())
            .or_default() += 1;
        *state
            .active_by_build
            .entry(build_id.to_string())
            .or_default() += 1;
        Ok(StreamAdmission {
            state: self.state.clone(),
            user_id: user_id.to_string(),
            limit_key: limit_key.to_string(),
            build_id: build_id.to_string(),
        })
    }

    fn lock(&self) -> MutexGuard<'_, StreamState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

struct StreamAdmission {
    state: Arc<Mutex<StreamState>>,
    user_id: String,
    limit_key: String,
    build_id: String,
}

impl Drop for StreamAdmission {
    fn drop(&mut self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.active_total -= 1;
        decrement_count(&mut state.active_by_user, &self.user_id);
        decrement_count(&mut state.active_by_key, &self.limit_key);
        decrement_count(&mut state.active_by_build, &self.build_id);
    }
}

fn decrement_count(counts: &mut HashMap<String, usize>, key: &str) {
    let remove = counts.get(key).is_some_and(|count| *count == 1);
    if remove {
        counts.remove(key);
    } else if let Some(count) = counts.get_mut(key) {
        *count -= 1;
    }
}

impl Default for StreamTokenStore {
    fn default() -> Self {
        Self::new()
    }
}

// ── Query parameters ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct GetBuildLogsQuery {
    pub after_sequence: Option<i64>,
    pub limit: Option<i64>,
    /// Only lines of this step, by its name in the build.
    pub step: Option<String>,
    /// Only the last this many matching lines.
    pub tail: Option<i64>,
    /// Only lines that contain this text, ignoring case.
    pub search: Option<String>,
    /// With `search`, also this many lines before and after each match.
    pub context: Option<i64>,
}

/// Largest page of log lines one request returns.
const MAX_LOG_PAGE: i64 = 5000;

/// One stored log row with the step it belongs to.
pub(crate) struct StepLogRow {
    pub(crate) sequence: i64,
    pub(crate) content: String,
    pub(crate) stream: String,
    pub(crate) step: Option<String>,
}

/// Every log row of a build, oldest first, each tagged with the step whose
/// start marker came last before it. Rows before the first marker, and rows
/// whose marker was dropped from an oversized log, have no step.
pub(crate) async fn load_step_log_rows(
    pool: &sqlx::SqlitePool,
    build_id: &str,
) -> sqlx::Result<Vec<StepLogRow>> {
    let rows: Vec<(i64, String, String)> = sqlx::query_as(
        "SELECT sequence, content, stream FROM build_logs \
         WHERE build_id = ?1 ORDER BY sequence ASC",
    )
    .bind(build_id)
    .fetch_all(pool)
    .await?;
    let mut current: Option<String> = None;
    Ok(rows
        .into_iter()
        .map(|(sequence, content, stream)| {
            if let Some(name) = content
                .lines()
                .rev()
                .find_map(crate::build_failure_hint::step_started)
            {
                current = Some(name);
            }
            StepLogRow {
                sequence,
                content,
                stream,
                step: current.clone(),
            }
        })
        .collect())
}

/// The rows that contain `search` (ignoring case; `search` is lowercase),
/// each with `context` rows around it, in log order. All rows without a
/// search.
fn filter_with_context(
    rows: Vec<StepLogRow>,
    search: Option<&str>,
    context: usize,
) -> Vec<StepLogRow> {
    let Some(search) = search else { return rows };
    let mut keep = vec![false; rows.len()];
    for (index, row) in rows.iter().enumerate() {
        if row.content.to_lowercase().contains(search) {
            let end = (index + context).min(rows.len() - 1);
            for slot in &mut keep[index.saturating_sub(context)..=end] {
                *slot = true;
            }
        }
    }
    rows.into_iter()
        .zip(keep)
        .filter_map(|(row, keep)| keep.then_some(row))
        .collect()
}

fn wants_plain_text(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|accept| {
            let accept = accept.to_ascii_lowercase();
            accept.contains("text/plain") && !accept.contains("application/json")
        })
}

fn invalid_log_query(message: &str) -> (StatusCode, Json<ApiError>) {
    api_err(StatusCode::BAD_REQUEST, "invalid_input", message)
}

#[derive(Debug, Deserialize)]
pub struct SseTokenQuery {
    pub token: Option<String>,
}

async fn load_build_project_id(
    pool: &sqlx::SqlitePool,
    build_id: &str,
) -> Result<String, (StatusCode, Json<ApiError>)> {
    sqlx::query_scalar("SELECT project_id FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load build project");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch build",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "not_found", "Build not found"))
}

pub(crate) async fn require_build_log_read(
    pool: &sqlx::SqlitePool,
    session: &SessionInfo,
    build_id: &str,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    require_build_permission(pool, session, build_id, ProjectPermission::Read).await
}

/// `permission` on the build's app, for the signed-in person or token.
pub(crate) async fn require_build_permission(
    pool: &sqlx::SqlitePool,
    session: &SessionInfo,
    build_id: &str,
    permission: ProjectPermission,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let project_id = load_build_project_id(pool, build_id).await?;
    // Log streams outlive the request scope, so apply the token's app list
    // from the session itself.
    if !session.allows_project(&project_id) {
        return Err(api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Build not found",
        ));
    }
    let effective = resolve_effective_project_role(
        pool,
        &session.user_id,
        &session.role,
        &project_id,
        &session.auth_source,
    )
    .await?;
    require_project_permission(&effective, permission)
}

pub(crate) async fn load_current_stream_session(
    pool: &sqlx::SqlitePool,
    authorization: &StreamAuthorization,
) -> Result<Option<SessionInfo>, sqlx::Error> {
    match authorization.auth_source {
        AuthSource::Session => {
            let row = sqlx::query(
                "SELECT u.id, u.email, u.oidc_subject, u.role, s.expires_at \
                 FROM sessions s JOIN users u ON u.id = s.user_id \
                 WHERE s.token_hash = ?1 AND s.expires_at > ?2 AND u.status = 'active'",
            )
            .bind(&authorization.credential_hash)
            .bind(now_unix())
            .fetch_optional(pool)
            .await?;
            Ok(row.map(|row| SessionInfo {
                user_id: row.get("id"),
                email: row.get("email"),
                oidc_subject: row.get("oidc_subject"),
                role: row.get("role"),
                expires_at: row.get("expires_at"),
                auth_source: AuthSource::Session,
                token: None,
            }))
        }
        AuthSource::ApiToken => {
            crate::api_tokens::validate_api_token_hash(pool, &authorization.credential_hash).await
        }
    }
}

async fn require_current_stream_authorization(
    pool: &sqlx::SqlitePool,
    authorization: &StreamAuthorization,
    build_id: &str,
) -> Result<SessionInfo, (StatusCode, Json<ApiError>)> {
    if authorization.expires_at <= now_unix() {
        return Err(api_err(
            StatusCode::UNAUTHORIZED,
            "stream_authorization_ended",
            "Stream authorization expired",
        ));
    }

    let session = load_current_stream_session(pool, authorization)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to revalidate stream authorization");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to validate stream authorization",
            )
        })?
        .filter(|session| session.user_id == authorization.user_id)
        .ok_or_else(|| {
            api_err(
                StatusCode::UNAUTHORIZED,
                "stream_authorization_ended",
                "Stream authorization is no longer active",
            )
        })?;

    require_build_log_read(pool, &session, build_id).await?;
    Ok(session)
}

// ── Handlers ────────────────────────────────────────────────────

async fn load_pending_log_page(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    after_sequence: i64,
) -> Result<Vec<BuildLogChunk>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT sequence, content, stream FROM build_logs \
         WHERE build_id = ?1 AND sequence > ?2 \
         ORDER BY sequence ASC LIMIT ?3",
    )
    .bind(build_id)
    .bind(after_sequence)
    .bind(SSE_LOG_PAGE_SIZE)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .iter()
        .map(|row| BuildLogChunk {
            sequence: row.get("sequence"),
            content: row.get("content"),
            stream: row.get("stream"),
        })
        .collect())
}

async fn load_build_status(
    pool: &sqlx::SqlitePool,
    build_id: &str,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT status FROM builds WHERE id = ?1")
        .bind(build_id)
        .fetch_optional(pool)
        .await
}

fn is_terminal_build_status(status: &str) -> bool {
    matches!(
        status,
        "succeeded" | "failed" | "canceled" | "timed_out" | "expired"
    )
}

enum StreamWakeup {
    AuthorizationCheck,
    Recovery,
    FetchLogs,
    CheckStatus,
    LogEvent(Result<BuildLogEvent, broadcast::error::RecvError>),
    BuildStateEvent(Result<BuildStateEvent, broadcast::error::RecvError>),
}

async fn receive_scheduler_event(
    log_events: &mut broadcast::Receiver<BuildLogEvent>,
    build_state_events: &mut broadcast::Receiver<BuildStateEvent>,
) -> StreamWakeup {
    tokio::select! {
        event = log_events.recv() => StreamWakeup::LogEvent(event),
        event = build_state_events.recv() => StreamWakeup::BuildStateEvent(event),
    }
}

/// `POST /v1/runners/{runner_id}/jobs/{job_id}/logs` — runner appends log chunks.
pub async fn append_build_logs(
    State(state): State<Arc<AppState>>,
    Path((runner_id, job_id)): Path<(String, String)>,
    runner_auth: RunnerAuth,
    Json(req): Json<AppendBuildLogsRequest>,
) -> ApiResult<AppendBuildLogsResponse> {
    // Verify runner identity matches the path
    if runner_auth.runner_id != runner_id {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }

    let pool = state.db.clone();

    // Verify build exists and belongs to this runner
    let build_row = sqlx::query("SELECT runner_id FROM builds WHERE id = ?1")
        .bind(&job_id)
        .fetch_optional(&pool)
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

    if req.chunks.is_empty() {
        return Ok(Json(AppendBuildLogsResponse { appended: 0 }));
    }

    let now = now_unix();
    let appended = store_log_chunks(&pool, &job_id, &req.chunks, now)
        .await
        .map_err(|e| {
            error!(error = %e, build_id = %job_id, "failed to store build log chunks");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to insert log chunk",
            )
        })?;

    info!(
        build_id = %job_id,
        runner_id = %runner_id,
        appended = appended,
        "log chunks appended"
    );

    if appended > 0 {
        match sqlx::query_scalar::<_, Option<i64>>(
            "SELECT MAX(sequence) FROM build_logs WHERE build_id = ?1",
        )
        .bind(&job_id)
        .fetch_one(&pool)
        .await
        {
            Ok(Some(latest_sequence)) => state.scheduler.publish_log_event(BuildLogEvent {
                build_id: job_id,
                latest_sequence,
            }),
            Ok(None) => {}
            Err(error) => {
                warn!(error = %error, build_id = %job_id, "failed to publish build log wakeup");
            }
        }
    }

    Ok(Json(AppendBuildLogsResponse { appended }))
}

/// Insert log chunks and trim the build's log back under the cap in one
/// transaction, so concurrent appends cannot push it past the limit.
async fn store_log_chunks(
    pool: &sqlx::SqlitePool,
    build_id: &str,
    chunks: &[BuildLogChunk],
    now: i64,
) -> Result<i64, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let mut appended: i64 = 0;

    // Batch insert to reduce per-row SQL overhead. 100 keeps us safely under
    // SQLite's bind parameter limit (6 params/row => 600 params/query).
    for batch in chunks.chunks(100) {
        let mut qb = QueryBuilder::<Sqlite>::new(
            "INSERT OR IGNORE INTO build_logs (id, build_id, sequence, content, stream, created_at) ",
        );
        qb.push_values(batch, |mut b, chunk| {
            let content = truncate_utf8_bytes(&chunk.content, MAX_LINE_BYTES);
            b.push_bind(Uuid::new_v4().to_string())
                .push_bind(build_id)
                .push_bind(chunk.sequence)
                .push_bind(content)
                .push_bind(&chunk.stream)
                .push_bind(now);
        });
        appended += qb.build().execute(&mut *tx).await?.rows_affected() as i64;
    }

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM build_logs WHERE build_id = ?1")
        .bind(build_id)
        .fetch_one(&mut *tx)
        .await?;
    let excess = count - MAX_LOG_LINES_PER_BUILD;
    if excess > 0 {
        // Rows by sequence: the head, then the marker, then the tail. Drop the
        // oldest tail rows.
        sqlx::query(
            "DELETE FROM build_logs WHERE id IN (SELECT id FROM build_logs WHERE build_id = ?1 \
             ORDER BY sequence ASC LIMIT ?2 OFFSET ?3)",
        )
        .bind(build_id)
        .bind(excess)
        .bind(LOG_HEAD_LINES + 1)
        .execute(&mut *tx)
        .await?;
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT id, sequence FROM build_logs WHERE build_id = ?1 \
             ORDER BY sequence ASC LIMIT 2 OFFSET ?2",
        )
        .bind(build_id)
        .bind(LOG_HEAD_LINES)
        .fetch_all(&mut *tx)
        .await?;
        if let [(marker_id, marker_sequence), (_, next_sequence)] = rows.as_slice() {
            // Runner sequences are consecutive, so the gap is the number of
            // lines replaced by the marker.
            let omitted = next_sequence - marker_sequence;
            sqlx::query("UPDATE build_logs SET content = ?1, stream = 'stderr' WHERE id = ?2")
                .bind(format!(
                    "[oore] {omitted} log lines omitted. Logs keep the first {LOG_HEAD_LINES} \
                     and the latest {} lines of a build.",
                    MAX_LOG_LINES_PER_BUILD - LOG_HEAD_LINES - 1
                ))
                .bind(marker_id)
                .execute(&mut *tx)
                .await?;
        }
    }

    tx.commit().await?;
    Ok(appended)
}

/// `GET /v1/builds/{build_id}/logs` — fetch build logs with pagination.
///
/// `step`, `search` and `tail` narrow the lines; with any of them `total`
/// counts the matching lines. `Accept: text/plain` answers with the lines
/// alone, one per line.
pub async fn get_build_logs(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
    Query(params): Query<GetBuildLogsQuery>,
    headers: HeaderMap,
) -> Result<Response, (StatusCode, Json<ApiError>)> {
    let pool = state.db.clone();
    require_build_log_read(&pool, &auth.0, &build_id).await?;

    let after_seq = params.after_sequence.unwrap_or(-1);
    let limit = params.limit.unwrap_or(1000);
    if limit <= 0 {
        return Err(invalid_log_query("limit must be greater than zero"));
    }
    let limit = limit.min(MAX_LOG_PAGE);
    let tail = match params.tail {
        Some(tail) if tail <= 0 => {
            return Err(invalid_log_query("tail must be greater than zero"));
        }
        Some(tail) => Some(tail.min(MAX_LOG_PAGE)),
        None => None,
    };
    let step = params
        .step
        .as_deref()
        .map(str::trim)
        .filter(|step| !step.is_empty());
    let search = params
        .search
        .as_deref()
        .map(str::trim)
        .filter(|search| !search.is_empty())
        .map(str::to_lowercase);
    if search
        .as_ref()
        .is_some_and(|search| search.chars().count() > 200)
    {
        return Err(invalid_log_query("search must be at most 200 characters"));
    }
    let context = match params.context {
        Some(context) if !(0..=50).contains(&context) => {
            return Err(invalid_log_query("context must be between 0 and 50"));
        }
        Some(context) => context as usize,
        None => 0,
    };

    let store_error = |e: sqlx::Error| {
        error!(error = %e, "failed to fetch build logs");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch build logs",
        )
    };

    let response = if step.is_none() && search.is_none() && tail.is_none() {
        let rows = sqlx::query(
            "SELECT sequence, content, stream FROM build_logs \
             WHERE build_id = ?1 AND sequence > ?2 \
             ORDER BY sequence ASC LIMIT ?3",
        )
        .bind(&build_id)
        .bind(after_seq)
        .bind(limit)
        .fetch_all(&pool)
        .await
        .map_err(store_error)?;

        let logs: Vec<BuildLogChunk> = rows
            .iter()
            .map(|r| BuildLogChunk {
                sequence: r.get("sequence"),
                content: r.get("content"),
                stream: r.get("stream"),
            })
            .collect();

        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM build_logs WHERE build_id = ?1")
            .bind(&build_id)
            .fetch_one(&pool)
            .await
            .unwrap_or(0);
        BuildLogsResponse { logs, total }
    } else {
        let rows = load_step_log_rows(&pool, &build_id)
            .await
            .map_err(store_error)?;
        let in_scope: Vec<StepLogRow> = rows
            .into_iter()
            .filter(|row| row.sequence > after_seq)
            .filter(|row| step.is_none_or(|step| row.step.as_deref() == Some(step)))
            .collect();
        let matching = filter_with_context(in_scope, search.as_deref(), context);
        let total = matching.len() as i64;
        let page: Vec<StepLogRow> = match tail {
            Some(tail) => {
                let skip = matching.len().saturating_sub(tail as usize);
                matching.into_iter().skip(skip).collect()
            }
            None => matching.into_iter().take(limit as usize).collect(),
        };
        BuildLogsResponse {
            logs: page
                .into_iter()
                .map(|row| BuildLogChunk {
                    sequence: row.sequence,
                    content: row.content,
                    stream: row.stream,
                })
                .collect(),
            total,
        }
    };

    if wants_plain_text(&headers) {
        let mut body = String::new();
        for chunk in &response.logs {
            body.push_str(&chunk.content);
            if !chunk.content.ends_with('\n') {
                body.push('\n');
            }
        }
        return Ok((
            [
                (
                    header::CONTENT_TYPE,
                    "text/plain; charset=utf-8".to_string(),
                ),
                (
                    header::HeaderName::from_static("x-oore-log-total"),
                    response.total.to_string(),
                ),
            ],
            body,
        )
            .into_response());
    }
    Ok(Json(response).into_response())
}

/// `POST /v1/builds/{build_id}/stream-token` — exchange session for a short-lived SSE streaming token.
pub async fn create_stream_token(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(build_id): Path<String>,
    headers: axum::http::HeaderMap,
) -> ApiResult<StreamTokenResponse> {
    // Verify build exists
    let pool = state.db.clone();
    require_build_log_read(&pool, &auth.0, &build_id).await?;

    let credential_hash = hash_token(crate::util::extract_bearer(&headers).ok_or_else(|| {
        api_err(
            StatusCode::UNAUTHORIZED,
            "missing_auth",
            "Authentication required",
        )
    })?);
    let (token, expires_at) = state
        .stream_tokens
        .create(&auth.0, credential_hash, &build_id)
        .ok_or_else(|| {
            api_err(
                StatusCode::TOO_MANY_REQUESTS,
                "stream_token_limit",
                "Too many outstanding stream tokens",
            )
        })?;

    info!(
        build_id = %build_id,
        user = %auth.0.email,
        "stream token issued"
    );

    Ok(Json(StreamTokenResponse { token, expires_at }))
}

/// `GET /v1/builds/{build_id}/logs/stream` — SSE stream for live build logs.
pub async fn stream_build_logs(
    State(state): State<Arc<AppState>>,
    Path(build_id): Path<String>,
    Query(sse_query): Query<SseTokenQuery>,
    headers: axum::http::HeaderMap,
) -> Result<axum::response::Response, (StatusCode, Json<ApiError>)> {
    // Authenticate: ?token= accepts ONLY short-lived stream tokens (never session tokens).
    // Authorization header accepts full session tokens for non-browser clients (curl, etc.).
    // This prevents long-lived session tokens from appearing in URL query strings.
    let query_token = sse_query.token.as_deref();
    let header_token = crate::util::extract_bearer(&headers);

    let authorization = if let Some(qt) = query_token {
        // Query param: must be a valid one-use stream token — reject if not
        let entry = state.stream_tokens.consume(qt).ok_or_else(|| {
            api_err(
                StatusCode::UNAUTHORIZED,
                "invalid_stream_token",
                "Invalid or expired stream token (obtain one via POST /v1/builds/{build_id}/stream-token)",
            )
        })?;
        if entry.build_id != build_id {
            return Err(api_err(
                StatusCode::FORBIDDEN,
                "stream_token_build_mismatch",
                "Stream token is not valid for this build",
            ));
        }
        entry.authorization
    } else if let Some(ht) = header_token {
        // Authorization header: accept full session token (non-browser clients)
        let session = state
            .sessions
            .validate_session(ht)
            .await
            .map_err(|e| {
                error!(error = %e, "session validation failed");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "session_error",
                    "Session validation failed",
                )
            })?
            .ok_or_else(|| {
                api_err(
                    StatusCode::UNAUTHORIZED,
                    "invalid_session",
                    "Invalid or expired session token",
                )
            })?;
        StreamAuthorization {
            user_id: session.user_id,
            credential_hash: hash_token(ht),
            auth_source: AuthSource::Session,
            expires_at: (now_unix() + STREAM_TOKEN_TTL_SECS).min(session.expires_at),
        }
    } else {
        return Err(api_err(
            StatusCode::UNAUTHORIZED,
            "missing_auth",
            "Authentication required (pass token query param or Authorization header)",
        ));
    };

    let pool = state.db.clone();
    let session = require_current_stream_authorization(&pool, &authorization, &build_id).await?;
    let Ok(admission) =
        state
            .stream_tokens
            .acquire(&session.user_id, &session.limit_key(), &build_id)
    else {
        return Ok(crate::util::limit_reached_response(
            "stream_limit",
            format!(
                "Too many live log streams: at most {MAX_ACTIVE_STREAMS_PER_USER} per API token or browser sign-in, {MAX_ACTIVE_STREAMS_PER_PERSON} per person and {MAX_ACTIVE_STREAMS_PER_BUILD} per build. Close a stream or read the logs with GET /v1/builds/{{build_id}}/logs."
            ),
            5,
        ));
    };

    // Check for Last-Event-ID header for reconnection support
    let last_event_id: i64 = headers
        .get("Last-Event-ID")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(-1);

    let log_events = state.scheduler.subscribe_log_events();
    let build_state_events = state.scheduler.subscribe_events();
    let stream = build_log_sse_stream(
        pool,
        build_id,
        last_event_id,
        authorization,
        admission,
        log_events,
        build_state_events,
    );

    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response())
}

/// Produce an event-driven SSE stream with bounded recovery polling.
fn build_log_sse_stream(
    pool: sqlx::SqlitePool,
    build_id: String,
    initial_last_seq: i64,
    authorization: StreamAuthorization,
    admission: StreamAdmission,
    mut log_events: broadcast::Receiver<BuildLogEvent>,
    mut build_state_events: broadcast::Receiver<BuildStateEvent>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    async_stream::stream! {
        let _admission = admission;
        let mut last_seq = initial_last_seq;
        let now = tokio::time::Instant::now();
        let mut authorization_interval = tokio::time::interval_at(
            now + SSE_AUTHORIZATION_CHECK_INTERVAL,
            SSE_AUTHORIZATION_CHECK_INTERVAL,
        );
        authorization_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut recovery_interval = tokio::time::interval_at(
            now + SSE_RECOVERY_INTERVAL,
            SSE_RECOVERY_INTERVAL,
        );
        recovery_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut fetch_logs_now = true;
        let mut check_status_now = true;
        let mut done_after_logs: Option<&'static str> = None;

        loop {
            let wakeup = tokio::select! {
                biased;
                _ = authorization_interval.tick() => StreamWakeup::AuthorizationCheck,
                _ = recovery_interval.tick() => StreamWakeup::Recovery,
                _ = std::future::ready(()), if fetch_logs_now => StreamWakeup::FetchLogs,
                _ = std::future::ready(()), if check_status_now && !fetch_logs_now => StreamWakeup::CheckStatus,
                event = receive_scheduler_event(&mut log_events, &mut build_state_events) => event,
            };

            match wakeup {
                StreamWakeup::AuthorizationCheck => {
                    if require_current_stream_authorization(&pool, &authorization, &build_id)
                        .await
                        .is_err()
                    {
                        yield Ok(Event::default().event("done").data("authorization_ended"));
                        break;
                    }
                }
                StreamWakeup::Recovery => {
                    fetch_logs_now = true;
                    check_status_now = true;
                }
                StreamWakeup::FetchLogs => {
                    if require_current_stream_authorization(&pool, &authorization, &build_id)
                        .await
                        .is_err()
                    {
                        yield Ok(Event::default().event("done").data("authorization_ended"));
                        break;
                    }
                    match load_pending_log_page(&pool, &build_id, last_seq).await {
                        Ok(logs) => {
                            fetch_logs_now = logs.len() == SSE_LOG_PAGE_SIZE as usize;
                            for chunk in logs {
                                last_seq = chunk.sequence;
                                let data = serde_json::to_string(&chunk).unwrap_or_default();
                                yield Ok(
                                    Event::default()
                                        .event("log")
                                        .id(last_seq.to_string())
                                        .data(data),
                                );
                            }
                        }
                        Err(error) => {
                            fetch_logs_now = false;
                            warn!(error = %error, build_id = %build_id, "failed to fetch build logs for SSE");
                        }
                    }

                    if !fetch_logs_now && let Some(reason) = done_after_logs.take() {
                        yield Ok(Event::default().event("done").data(reason));
                        break;
                    }
                }
                StreamWakeup::CheckStatus => {
                    check_status_now = false;
                    match load_build_status(&pool, &build_id).await {
                        Ok(Some(status)) if is_terminal_build_status(&status) => {
                            yield Ok(Event::default().event("done").data("build_finished"));
                            break;
                        }
                        Ok(Some(_)) => {}
                        Ok(None) => {
                            yield Ok(Event::default().event("done").data("build_not_found"));
                            break;
                        }
                        Err(error) => {
                            warn!(error = %error, build_id = %build_id, "failed to check build status for SSE");
                        }
                    }
                }
                StreamWakeup::LogEvent(Ok(event))
                    if event.build_id == build_id && event.latest_sequence > last_seq =>
                {
                    fetch_logs_now = true;
                }
                StreamWakeup::BuildStateEvent(Ok(event))
                    if event.build_id == build_id && is_terminal_build_status(&event.to_status) =>
                {
                    fetch_logs_now = true;
                    done_after_logs = Some("build_finished");
                }
                StreamWakeup::LogEvent(Err(broadcast::error::RecvError::Lagged(skipped))) => {
                    warn!(build_id = %build_id, skipped, "build log SSE receiver lagged; recovering from SQLite");
                    fetch_logs_now = true;
                    check_status_now = true;
                }
                StreamWakeup::BuildStateEvent(Err(broadcast::error::RecvError::Lagged(skipped))) => {
                    warn!(build_id = %build_id, skipped, "build state SSE receiver lagged; recovering from SQLite");
                    fetch_logs_now = true;
                    check_status_now = true;
                }
                StreamWakeup::LogEvent(Err(broadcast::error::RecvError::Closed))
                | StreamWakeup::BuildStateEvent(Err(broadcast::error::RecvError::Closed)) => break,
                StreamWakeup::LogEvent(Ok(_)) | StreamWakeup::BuildStateEvent(Ok(_)) => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u1', 'dev@example.com', 'sub', 'owner', 0, 0)",
            "INSERT INTO projects (id, name, created_by, created_at, updated_at) VALUES ('p1', 'App', 'u1', 0, 0)",
            "INSERT INTO pipelines (id, project_id, name, created_at, updated_at) VALUES ('pl1', 'p1', 'main', 0, 0)",
            "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, queued_at, created_at, updated_at) \
             VALUES ('b1', 'p1', 'pl1', 1, 'running', 'manual', 0, 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        pool
    }

    fn lines(sequences: std::ops::Range<i64>) -> Vec<BuildLogChunk> {
        sequences
            .map(|sequence| BuildLogChunk {
                sequence,
                content: format!("line {sequence}"),
                stream: "stdout".to_string(),
            })
            .collect()
    }

    async fn stored(pool: &sqlx::SqlitePool) -> Vec<(i64, String)> {
        sqlx::query_as(
            "SELECT sequence, content FROM build_logs WHERE build_id = 'b1' ORDER BY sequence",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn oversized_logs_keep_their_start_and_end() {
        let pool = pool().await;
        let total = MAX_LOG_LINES_PER_BUILD + 2_500;
        // One line per request at the end, as the runner sends them.
        store_log_chunks(&pool, "b1", &lines(0..total - 3), 0)
            .await
            .unwrap();
        for sequence in total - 3..total {
            let appended = store_log_chunks(&pool, "b1", &lines(sequence..sequence + 1), 0)
                .await
                .unwrap();
            assert_eq!(appended, 1);
        }

        let rows = stored(&pool).await;
        assert_eq!(rows.len() as i64, MAX_LOG_LINES_PER_BUILD);
        assert_eq!(rows[0], (0, "line 0".to_string()));
        let head = LOG_HEAD_LINES as usize;
        assert_eq!(rows[head - 1].1, format!("line {}", LOG_HEAD_LINES - 1));
        assert_eq!(rows[head].0, LOG_HEAD_LINES);
        assert!(
            rows[head].1.starts_with("[oore] 2501 log lines omitted."),
            "{}",
            rows[head].1
        );
        assert_eq!(rows[head + 1].0, LOG_HEAD_LINES + 2_501);
        assert_eq!(
            rows.last().unwrap(),
            &(total - 1, format!("line {}", total - 1))
        );
    }

    #[tokio::test]
    async fn logs_under_the_cap_are_untouched() {
        let pool = pool().await;
        store_log_chunks(&pool, "b1", &lines(0..MAX_LOG_LINES_PER_BUILD), 0)
            .await
            .unwrap();
        // A retried chunk is ignored rather than counted twice.
        let appended = store_log_chunks(&pool, "b1", &lines(5..6), 0)
            .await
            .unwrap();

        assert_eq!(appended, 0);
        let rows = stored(&pool).await;
        assert_eq!(rows.len() as i64, MAX_LOG_LINES_PER_BUILD);
        assert!(rows.iter().all(|(_, content)| content.starts_with("line ")));
    }
}
