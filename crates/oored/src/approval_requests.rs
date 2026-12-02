//! "Ask a person first" (T7): a token can mark abilities as needing a
//! person's approval. A call that needs such an ability does not run. It is
//! kept here and answered with 202 and an approval request. When a person
//! who could do the call themselves approves it, the call runs once, as the
//! token, and its answer is kept on the request.
//!
//! How a call is held:
//! - `extractors::scope_request_auth` turns gates on for a mutating request
//!   signed in with a token that has gates (`session::RequestGate`).
//! - The permission helpers (`rbac`, `project_rbac`, `AuthUser::require_role`)
//!   answer "no" for a gated ability and record what a person would need to
//!   approve it (`session::GateCheck`).
//! - [`hold_gated_calls`] sees the record on the refused answer, keeps the
//!   request and answers 202 instead.
//!
//! How an approved call runs: [`approve_approval_request`] claims the request
//! (`pending` to `running`, once), loads the token again by id (a revoked or
//! expired token fails the request), and sends the stored call through the
//! daemon's own router with an [`ApprovedReplay`] extension. The auth layer
//! signs that request in as the token with gates off. Extensions never come
//! from the wire.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Json;
use axum::body::{Body, to_bytes};
use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use oore_contract::{
    ApiError, ApprovalRequest, ApprovalRequestResult, ApprovalRequestStatus,
    ListApprovalRequestsResponse,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::sqlite::SqliteRow;
use sqlx::{QueryBuilder, Row, Sqlite, SqlitePool};
use tower::ServiceExt;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::extractors::AuthUser;
use crate::project_rbac::{ProjectPermission, resolve_effective_project_role, role_allows};
use crate::session::{Ability, AuthSource, GateCheck, GatedCall, SessionInfo, current_gate};
use crate::store::write_audit_log;
use crate::util::{api_err, now_unix};

type ApiErr = (StatusCode, Json<ApiError>);

/// How long a request waits for a person.
pub const APPROVAL_TTL_SECS: i64 = 24 * 60 * 60;
/// A request still `running` after this long was cut off (the daemon
/// stopped mid-call) and is marked failed.
const RUNNING_TIMEOUT_SECS: i64 = 15 * 60;
/// Bodies larger than this cannot be held for approval.
const MAX_HELD_BODY_BYTES: usize = 1024 * 1024;
/// Answers larger than this are kept without their body.
const MAX_RESULT_BYTES: usize = 2 * 1024 * 1024;

/// Marks a request as an approved call, run as `0`'s token with gates off.
/// Only this module creates it; `scope_request_auth` honours it.
#[derive(Clone)]
pub(crate) struct ApprovedReplay(pub Box<SessionInfo>);

/// Calls that change something. Only these are held; reads always run.
pub fn is_mutating(method: &Method) -> bool {
    matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    )
}

/// The gated check this request stopped at, when its answer is the refusal
/// that check caused.
pub(crate) fn held_call(status: StatusCode) -> Option<GatedCall> {
    if !matches!(status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND) {
        return None;
    }
    current_gate()
        .filter(|gate| gate.enforced())
        .and_then(|gate| gate.gated())
}

fn store_error(message: &'static str) -> impl FnOnce(sqlx::Error) -> ApiErr {
    move |e| {
        error!(error = %e, "{message}");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", message)
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn seal(bytes: &[u8], key: &[u8]) -> anyhow::Result<String> {
    crate::crypto::encrypt(
        &base64::engine::general_purpose::STANDARD.encode(bytes),
        key,
    )
}

fn open(sealed: &str, key: &[u8]) -> Option<Vec<u8>> {
    let encoded = crate::crypto::decrypt(sealed, key).ok()?;
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()
}

// ── Holding a gated call ────────────────────────────────────────

/// Router layer, inside `scope_request_auth`: keep a call that stopped at
/// a gated ability and answer 202 with its approval request.
pub async fn hold_gated_calls(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let Some(grant) = current_gate()
        .filter(|gate| gate.enforced())
        .and_then(|_| crate::session::current_grant())
    else {
        return next.run(request).await;
    };

    let too_large = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<usize>().ok())
        .is_some_and(|len| len > MAX_HELD_BODY_BYTES);
    if too_large {
        // Run it unbuffered; if it needed approval it is refused, since a
        // body this large is not kept.
        let response = next.run(request).await;
        if held_call(response.status()).is_some() {
            return api_err(
                StatusCode::PAYLOAD_TOO_LARGE,
                "approval_request_too_large",
                "This call needs a person's approval, but its body is too large to keep",
            )
            .into_response();
        }
        return response;
    }

    let method = request.method().clone();
    let path = request
        .uri()
        .path_and_query()
        .map_or_else(|| request.uri().path().to_string(), |pq| pq.to_string());
    let content_type = header_string(request.headers(), header::CONTENT_TYPE.as_str());
    let idempotency_key = header_string(request.headers(), "idempotency-key");
    let (parts, body) = request.into_parts();
    let Ok(body) = to_bytes(body, MAX_HELD_BODY_BYTES).await else {
        return api_err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload_too_large",
            "Request body is too large",
        )
        .into_response();
    };
    let response = next
        .run(Request::from_parts(parts, Body::from(body.clone())))
        .await;
    let Some(held) = held_call(response.status()) else {
        return response;
    };

    let call = HeldCall {
        method: method.to_string(),
        path,
        content_type,
        idempotency_key,
        body: body.to_vec(),
    };
    match create(&state, &grant, &held, call).await {
        Ok(approval) => {
            let mut response = (StatusCode::ACCEPTED, Json(&approval)).into_response();
            if let Ok(location) =
                HeaderValue::from_str(&format!("/v1/approval-requests/{}", approval.id))
            {
                response.headers_mut().insert(header::LOCATION, location);
            }
            response
        }
        Err(e) => {
            error!(error = %e, "failed to keep a call for approval");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to keep the call for approval",
            )
            .into_response()
        }
    }
}

fn header_string(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

struct HeldCall {
    method: String,
    path: String,
    content_type: Option<String>,
    idempotency_key: Option<String>,
    body: Vec<u8>,
}

async fn create(
    state: &AppState,
    grant: &crate::session::TokenGrant,
    held: &GatedCall,
    call: HeldCall,
) -> anyhow::Result<ApprovalRequest> {
    let pool = &state.db;
    let now = now_unix();
    let body_hash = sha256_hex(&call.body);

    // The same call retried with its Idempotency-Key gets the request it
    // already has, so an agent's retry does not ask twice.
    if let Some(key) = &call.idempotency_key {
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT id FROM approval_requests WHERE token_id = ?1 AND idempotency_key = ?2 \
             AND method = ?3 AND path = ?4 AND body_hash = ?5 AND created_at > ?6 \
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&grant.id)
        .bind(key)
        .bind(&call.method)
        .bind(&call.path)
        .bind(&body_hash)
        .bind(now - APPROVAL_TTL_SECS)
        .fetch_optional(pool)
        .await?;
        if let Some(id) = existing
            && let Some(row) = load_row(pool, &id).await?
        {
            return Ok(to_view(state, &row, None).await);
        }
    }

    let id = Uuid::new_v4().to_string();
    let project_id = match &held.check {
        GateCheck::Project { project_id, .. } => project_id.clone(),
        _ => None,
    };
    let summary = summarize(&call.method, &call.path, &call.body);
    let gate_json = serde_json::to_string(&held.check)?;
    let sealed_body = if call.body.is_empty() {
        None
    } else {
        Some(seal(&call.body, &state.encryption_key)?)
    };
    sqlx::query(
        "INSERT INTO approval_requests (id, token_id, token_name, requested_by, ability, gate_json, \
           project_id, summary, method, path, content_type, body, body_hash, idempotency_key, \
           status, created_at, expires_at) \
         SELECT ?1, ?2, ?3, t.created_by, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'pending', ?14, ?15 \
         FROM api_tokens t WHERE t.id = ?2",
    )
    .bind(&id)
    .bind(&grant.id)
    .bind(&grant.name)
    .bind(held.ability.as_str())
    .bind(&gate_json)
    .bind(&project_id)
    .bind(&summary)
    .bind(&call.method)
    .bind(&call.path)
    .bind(&call.content_type)
    .bind(&sealed_body)
    .bind(&body_hash)
    .bind(&call.idempotency_key)
    .bind(now)
    .bind(now + APPROVAL_TTL_SECS)
    .execute(pool)
    .await?;

    let row = load_row(pool, &id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("approval request vanished"))?;
    let actor: Option<String> = row.get("requested_by");
    if let Err(e) = write_audit_log(
        pool,
        actor.as_deref(),
        "approval_request_created",
        "approval_request",
        Some(&id),
        Some(&format!(
            "ability={}, call={} {}",
            held.ability.as_str(),
            call.method,
            call.path
        )),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for an approval request");
    }
    info!(approval_request_id = %id, token_id = %grant.id, ability = held.ability.as_str(), "call held for approval");

    let view = to_view(state, &row, None).await;
    notify(state, &view, &held.check);
    Ok(view)
}

/// Tell the people who can approve it: notification channels and web push.
fn notify(state: &AppState, view: &ApprovalRequest, check: &GateCheck) {
    let pool = state.db.clone();
    let key = state.encryption_key.to_vec();
    let view = view.clone();
    let pushed = view.clone();
    let push = state.db.clone();
    let push_key = state.encryption_key.to_vec();
    let check = check.clone();
    tokio::spawn(async move {
        if let Err(e) =
            crate::notification_dispatch::dispatch_approval_requested(&pool, &key, &view).await
        {
            warn!(error = %e, "approval request notification not sent");
        }
    });
    tokio::spawn(async move {
        let recipients = match approvers_to_push(&push, &check).await {
            Ok(recipients) => recipients,
            Err(e) => {
                warn!(error = %e, "failed to find who to push an approval request to");
                return;
            }
        };
        let message = crate::web_push::PushMessage {
            title: "An agent is waiting for approval".to_string(),
            body: format!("{} (via token {})", pushed.summary, pushed.token_name),
            url: format!("/approvals/{}", pushed.id),
        };
        crate::web_push::push_now(&push, &push_key, &recipients, &message).await;
    });
}

/// People subscribed to web push who could approve the call: the owner and
/// admins, and for a call on one app its members.
async fn approvers_to_push(pool: &SqlitePool, check: &GateCheck) -> sqlx::Result<Vec<String>> {
    let project_id = match check {
        GateCheck::Project { project_id, .. } => project_id.clone(),
        _ => None,
    };
    sqlx::query_scalar(
        "SELECT DISTINCT s.user_id FROM web_push_subscriptions s JOIN users u ON u.id = s.user_id \
         WHERE u.status = 'active' AND (u.role IN ('owner', 'admin') OR (?1 IS NOT NULL AND EXISTS ( \
           SELECT 1 FROM project_members pm WHERE pm.user_id = u.id AND pm.project_id = ?1 \
           AND pm.role = 'maintainer')))",
    )
    .bind(project_id)
    .fetch_all(pool)
    .await
}

/// A few words on what a call does, for people deciding on it.
pub(crate) fn summarize(method: &str, path: &str, body: &[u8]) -> String {
    let path_only = path.split('?').next().unwrap_or(path);
    let segments: Vec<&str> = path_only.trim_matches('/').split('/').collect();
    let words = |s: &str| s.replace(['_', '-'], " ");
    let summary = match (method, segments.as_slice()) {
        ("POST", ["v1", "builds", _, "cancel"]) => Some("Cancel a build".to_string()),
        ("POST", ["v1", "builds", _, "rerun"]) => Some("Re-run a build".to_string()),
        ("POST", ["v1", "builds", _, "retry-step"]) => Some("Retry a build step".to_string()),
        ("POST", ["v1", "builds", _, "approve"]) => Some("Approve a waiting build".to_string()),
        ("POST", ["v1", "builds", _, "shares"]) => Some("Send a build to testers".to_string()),
        ("POST", ["v1", "projects", _, "builds"] | ["v1", "pipelines", _, "builds"]) => {
            Some("Start a build".to_string())
        }
        ("POST", ["v1", "releases"]) => Some("Start a store release".to_string()),
        ("POST", ["v1", "releases", _, action]) => {
            let mut summary = format!("{} a store release", capitalize(&words(action)));
            if *action == "raise"
                && let Some(fraction) = serde_json::from_slice::<serde_json::Value>(body)
                    .ok()
                    .and_then(|b| b["fraction"].as_f64())
            {
                summary.push_str(&format!(" to {}%", (fraction * 100.0).round()));
            }
            Some(summary)
        }
        ("POST", ["v1", "projects", _, "promotions"]) => Some("Promote a build".to_string()),
        ("POST", ["v1", "projects", _, "promotions", _, "approve"]) => {
            Some("Approve a promotion".to_string())
        }
        ("PUT", ["v1", "projects", _, "release-notes", _]) => Some("Set release notes".to_string()),
        ("POST", ["v1", "api-tokens"]) => Some("Create an API token".to_string()),
        _ => None,
    };
    summary.unwrap_or_else(|| format!("{method} {path_only}"))
}

fn capitalize(value: &str) -> String {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// Hide values that look secret before a body is shown to anyone.
fn redact(value: &mut serde_json::Value) {
    const SECRET_KEYS: &[&str] = &[
        "password",
        "passphrase",
        "secret",
        "token",
        "private",
        "credential",
        "certificate",
        "keystore",
        "p12",
        "p8",
        "value",
        "api_key",
        "content",
    ];
    match value {
        serde_json::Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                let lower = key.to_ascii_lowercase();
                if SECRET_KEYS.iter().any(|s| lower.contains(s)) && !item.is_null() {
                    *item = serde_json::Value::String("(hidden)".to_string());
                } else {
                    redact(item);
                }
            }
        }
        serde_json::Value::Array(items) => items.iter_mut().for_each(redact),
        _ => {}
    }
}

// ── Reading ─────────────────────────────────────────────────────

const SELECT_VIEW: &str = "SELECT a.*, p.name AS project_name, u.email AS requested_by_email, \
     d.email AS decided_by_email, tk.issued_by AS token_issued_by FROM approval_requests a \
     LEFT JOIN api_tokens tk ON tk.id = a.token_id \
     LEFT JOIN projects p ON p.id = a.project_id \
     LEFT JOIN users u ON u.id = a.requested_by \
     LEFT JOIN users d ON d.id = a.decided_by";

/// Whether `user_id` owns the token that asked: its owner, or the person
/// who made a service account's token.
fn owns(row: &SqliteRow, user_id: &str) -> bool {
    row.get::<String, _>("requested_by") == user_id
        || row.get::<Option<String>, _>("token_issued_by").as_deref() == Some(user_id)
}

async fn load_row(pool: &SqlitePool, id: &str) -> sqlx::Result<Option<SqliteRow>> {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "{SELECT_VIEW} WHERE a.id = ?1"
    )))
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// Mark requests nobody answered in time as expired, and calls cut off
/// mid-run as failed.
pub async fn expire_due(pool: &SqlitePool) -> sqlx::Result<()> {
    let now = now_unix();
    sqlx::query(
        "UPDATE approval_requests SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?1",
    )
    .bind(now)
    .execute(pool)
    .await?;
    sqlx::query(
        "UPDATE approval_requests SET status = 'failed', result_status = 500 \
         WHERE status = 'running' AND decided_at <= ?1",
    )
    .bind(now - RUNNING_TIMEOUT_SECS)
    .execute(pool)
    .await?;
    Ok(())
}

fn parse_status(value: &str) -> ApprovalRequestStatus {
    match value {
        "running" => ApprovalRequestStatus::Running,
        "approved" => ApprovalRequestStatus::Approved,
        "failed" => ApprovalRequestStatus::Failed,
        "denied" => ApprovalRequestStatus::Denied,
        "expired" => ApprovalRequestStatus::Expired,
        _ => ApprovalRequestStatus::Pending,
    }
}

fn status_name(status: ApprovalRequestStatus) -> &'static str {
    match status {
        ApprovalRequestStatus::Pending => "pending",
        ApprovalRequestStatus::Running => "running",
        ApprovalRequestStatus::Approved => "approved",
        ApprovalRequestStatus::Failed => "failed",
        ApprovalRequestStatus::Denied => "denied",
        ApprovalRequestStatus::Expired => "expired",
    }
}

async fn web_url(pool: &SqlitePool, id: &str) -> Option<String> {
    crate::commit_checks::frontend_base_url(pool)
        .await
        .map(|mut base| {
            base.set_path(&format!("/approvals/{id}"));
            base.set_query(None);
            base.set_fragment(None);
            String::from(base)
        })
}

async fn to_view(
    state: &AppState,
    row: &SqliteRow,
    viewer: Option<&SessionInfo>,
) -> ApprovalRequest {
    let id: String = row.get("id");
    let status = parse_status(&row.get::<String, _>("status"));
    let ability = row
        .get::<String, _>("ability")
        .parse()
        .unwrap_or(Ability::Manage);
    let request_body = row
        .get::<Option<String>, _>("body")
        .and_then(|sealed| open(&sealed, &state.encryption_key))
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .map(|mut value| {
            redact(&mut value);
            value
        });
    let result = row
        .get::<Option<i64>, _>("result_status")
        .and_then(|status| u16::try_from(status).ok())
        .map(|status| ApprovalRequestResult {
            status,
            body: row
                .get::<Option<String>, _>("result_body")
                .and_then(|sealed| open(&sealed, &state.encryption_key))
                .and_then(|bytes| serde_json::from_slice(&bytes).ok()),
        });
    let can_decide = match viewer {
        Some(viewer) if status == ApprovalRequestStatus::Pending => {
            can_approve(state, viewer, row).await
        }
        _ => false,
    };
    ApprovalRequest {
        url: web_url(&state.db, &id).await,
        id,
        status,
        ability,
        method: row.get("method"),
        path: row.get("path"),
        summary: row.get("summary"),
        request_body,
        token_id: row.get("token_id"),
        token_name: row.get("token_name"),
        requested_by_email: row
            .get::<Option<String>, _>("requested_by_email")
            .unwrap_or_default(),
        project_id: row.get("project_id"),
        project_name: row.get("project_name"),
        created_at: row.get("created_at"),
        expires_at: row.get("expires_at"),
        decided_by_email: row.get("decided_by_email"),
        decided_at: row.get("decided_at"),
        result,
        can_decide,
    }
}

/// Whether `person` holds the right the token was stopped at, by their own
/// role. A token's request can never be approved with more than the person
/// approving it could do themselves.
async fn can_approve(state: &AppState, person: &SessionInfo, row: &SqliteRow) -> bool {
    if person.auth_source != AuthSource::Session {
        return false;
    }
    let Ok(check) = serde_json::from_str::<GateCheck>(&row.get::<String, _>("gate_json")) else {
        return false;
    };
    let is_admin = person.role == "owner" || person.role == "admin";
    match check {
        GateCheck::Project {
            project_id: Some(project_id),
            permission,
        } => {
            let Some(permission) = ProjectPermission::from_name(&permission) else {
                return false;
            };
            match resolve_effective_project_role(
                &state.db,
                &person.user_id,
                &person.role,
                &project_id,
                &AuthSource::Session,
            )
            .await
            {
                Ok(role) => role_allows(&role, permission),
                Err(_) => false,
            }
        }
        GateCheck::Project {
            project_id: None, ..
        } => is_admin,
        GateCheck::Instance { resource, action } => {
            state.enforcer.role_allows(&person.role, &resource, &action)
        }
        GateCheck::Role { roles } => roles.contains(&person.role),
    }
}

/// Whether `viewer` may see the request at all. A token sees its own
/// requests; a person sees requests on their own tokens, on apps they are
/// a member of, and everything when they are the owner or an admin.
async fn can_see(pool: &SqlitePool, viewer: &SessionInfo, row: &SqliteRow) -> bool {
    if let Some(token_id) = viewer.token_id() {
        return row.get::<String, _>("token_id") == token_id;
    }
    if viewer.role == "owner" || viewer.role == "admin" {
        return true;
    }
    if owns(row, &viewer.user_id) {
        return true;
    }
    let Some(project_id) = row.get::<Option<String>, _>("project_id") else {
        return false;
    };
    sqlx::query_scalar::<_, i64>(
        "SELECT 1 FROM project_members WHERE project_id = ?1 AND user_id = ?2",
    )
    .bind(project_id)
    .bind(&viewer.user_id)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .is_some()
}

async fn visible_row(state: &AppState, auth: &AuthUser, id: &str) -> Result<SqliteRow, ApiErr> {
    expire_due(&state.db)
        .await
        .map_err(store_error("Failed to load the approval request"))?;
    let row = load_row(&state.db, id)
        .await
        .map_err(store_error("Failed to load the approval request"))?;
    match row {
        Some(row) if can_see(&state.db, &auth.0, &row).await => Ok(row),
        _ => Err(api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Approval request not found",
        )),
    }
}

#[derive(Debug, Deserialize)]
pub struct ListApprovalRequestsQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// `GET /v1/approval-requests`: waiting requests first, then the newest.
pub async fn list_approval_requests(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Query(params): Query<ListApprovalRequestsQuery>,
) -> Result<Json<ListApprovalRequestsResponse>, ApiErr> {
    let pool = &state.db;
    expire_due(pool)
        .await
        .map_err(store_error("Failed to list approval requests"))?;
    let limit = params.limit.unwrap_or(50).clamp(1, 100);
    let offset = params.offset.unwrap_or(0).max(0);
    let status = match params.status.as_deref().map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(value) => {
            let parsed = parse_status(value);
            if status_name(parsed) != value {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "status must be pending, running, approved, failed, denied, expired or all",
                ));
            }
            Some(value.to_string())
        }
    };

    let push_filters = |query: &mut QueryBuilder<Sqlite>| {
        if let Some(token_id) = auth.0.token_id() {
            query
                .push(" AND a.token_id = ")
                .push_bind(token_id.to_string());
        } else if auth.0.role != "owner" && auth.0.role != "admin" {
            query
                .push(" AND (a.requested_by = ")
                .push_bind(auth.0.user_id.clone())
                .push(" OR a.token_id IN (SELECT id FROM api_tokens WHERE issued_by = ")
                .push_bind(auth.0.user_id.clone())
                .push(")")
                .push(
                    " OR a.project_id IN (SELECT project_id FROM project_members WHERE user_id = ",
                )
                .push_bind(auth.0.user_id.clone())
                .push("))");
        }
        if let Some(status) = &status {
            query.push(" AND a.status = ").push_bind(status.clone());
        }
    };

    let mut count =
        QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM approval_requests a WHERE 1 = 1");
    push_filters(&mut count);
    let total: i64 = count
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(store_error("Failed to list approval requests"))?;

    let mut query = QueryBuilder::<Sqlite>::new(format!("{SELECT_VIEW} WHERE 1 = 1"));
    push_filters(&mut query);
    query
        .push(" ORDER BY CASE a.status WHEN 'pending' THEN 0 ELSE 1 END, a.created_at DESC, a.id LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);
    let rows = query
        .build()
        .fetch_all(pool)
        .await
        .map_err(store_error("Failed to list approval requests"))?;

    let mut approval_requests = Vec::with_capacity(rows.len());
    for row in &rows {
        approval_requests.push(to_view(&state, row, Some(&auth.0)).await);
    }
    Ok(Json(ListApprovalRequestsResponse {
        approval_requests,
        total,
    }))
}

/// `GET /v1/approval-requests/{id}`.
pub async fn get_approval_request(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<ApprovalRequest>, ApiErr> {
    let row = visible_row(&state, &auth, &id).await?;
    Ok(Json(to_view(&state, &row, Some(&auth.0)).await))
}

// ── Deciding ────────────────────────────────────────────────────

fn require_person(auth: &AuthUser) -> Result<(), ApiErr> {
    if auth.0.auth_source == AuthSource::Session {
        Ok(())
    } else {
        Err(api_err(
            StatusCode::FORBIDDEN,
            "approval_needs_person",
            "Only a signed-in person can approve or deny a request, not an API token",
        ))
    }
}

fn not_pending() -> ApiErr {
    api_err(
        StatusCode::CONFLICT,
        "approval_request_not_pending",
        "This request was already approved, denied or expired",
    )
}

/// `POST /v1/approval-requests/{id}/approve`: run the call once, as its
/// token, and keep the answer.
pub async fn approve_approval_request(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<ApprovalRequest>, ApiErr> {
    require_person(&auth)?;
    let row = visible_row(&state, &auth, &id).await?;
    if row.get::<String, _>("status") != "pending" {
        return Err(not_pending());
    }
    if !can_approve(&state, &auth.0, &row).await {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "approval_not_allowed",
            "You cannot do this yourself, so you cannot approve it",
        ));
    }

    let pool = &state.db;
    let now = now_unix();
    // Claim it: only one approval runs the call.
    let claimed = sqlx::query(
        "UPDATE approval_requests SET status = 'running', decided_by = ?1, decided_at = ?2 \
         WHERE id = ?3 AND status = 'pending' AND expires_at > ?2",
    )
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(store_error("Failed to approve the request"))?;
    if claimed.rows_affected() != 1 {
        return Err(not_pending());
    }
    let summary: String = row.get("summary");
    let token_name: String = row.get("token_name");
    if let Err(e) = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "approval_request_approved",
        "approval_request",
        Some(&id),
        Some(&format!("call={summary}, token={token_name}")),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for an approval");
    }

    // The token must still work now, not only when it asked.
    let token_id: String = row.get("token_id");
    let session = crate::api_tokens::session_for_token_id(pool, &token_id)
        .await
        .map_err(store_error("Failed to load the token"))?;
    let Some(session) = session else {
        let body = serde_json::json!({
            "error": "The token that asked was revoked or expired, so the call did not run",
            "code": "approval_token_invalid",
        });
        finish(
            &state,
            &id,
            "failed",
            409,
            Some("application/json"),
            body.to_string().as_bytes(),
        )
        .await?;
        return Err(api_err(
            StatusCode::CONFLICT,
            "approval_token_invalid",
            "The token that asked was revoked or expired, so the call did not run",
        ));
    };

    let connect_info = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .copied();
    let forwarded: Vec<(header::HeaderName, HeaderValue)> = request
        .headers()
        .iter()
        .filter(|(name, _)| *name == header::HOST || name.as_str().starts_with("x-forwarded-"))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let result = replay(&state, &row, session, connect_info, forwarded).await;
    let (status, content_type, body) = match result {
        Ok(answer) => answer,
        Err(message) => {
            let body = serde_json::json!({"error": message, "code": "internal_error"});
            finish(
                &state,
                &id,
                "failed",
                500,
                Some("application/json"),
                body.to_string().as_bytes(),
            )
            .await?;
            let row = load_row(pool, &id)
                .await
                .map_err(store_error("Failed to load the approval request"))?
                .ok_or_else(not_pending)?;
            return Ok(Json(to_view(&state, &row, Some(&auth.0)).await));
        }
    };
    finish(
        &state,
        &id,
        "approved",
        status,
        content_type.as_deref(),
        &body,
    )
    .await?;
    info!(approval_request_id = %id, status, "approved call ran");

    let row = load_row(pool, &id)
        .await
        .map_err(store_error("Failed to load the approval request"))?
        .ok_or_else(not_pending)?;
    Ok(Json(to_view(&state, &row, Some(&auth.0)).await))
}

/// Send the stored call through the router as the token, gates off.
async fn replay(
    state: &AppState,
    row: &SqliteRow,
    session: SessionInfo,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    forwarded: Vec<(header::HeaderName, HeaderValue)>,
) -> Result<(u16, Option<String>, Vec<u8>), String> {
    let router = state
        .api_router
        .get()
        .cloned()
        .ok_or_else(|| "The daemon is still starting".to_string())?;
    let method: String = row.get("method");
    let path: String = row.get("path");
    let body = match row.get::<Option<String>, _>("body") {
        Some(sealed) => open(&sealed, &state.encryption_key)
            .ok_or_else(|| "The stored call could not be read".to_string())?,
        None => Vec::new(),
    };
    let mut builder = axum::http::Request::builder()
        .method(method.as_str())
        .uri(path.as_str());
    if let Some(headers) = builder.headers_mut() {
        for (name, value) in forwarded {
            headers.insert(name, value);
        }
        headers.insert(header::ACCEPT, HeaderValue::from_static("application/json"));
        if let Some(content_type) = row
            .get::<Option<String>, _>("content_type")
            .and_then(|value| HeaderValue::from_str(&value).ok())
        {
            headers.insert(header::CONTENT_TYPE, content_type);
        }
    }
    let mut request = builder
        .body(Body::from(body))
        .map_err(|e| format!("The stored call is not a valid request: {e}"))?;
    request
        .extensions_mut()
        .insert(ApprovedReplay(Box::new(session)));
    if let Some(info) = connect_info {
        request.extensions_mut().insert(info);
    }
    let response = match router.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    };
    let status = response.status().as_u16();
    let content_type = header_string(response.headers(), header::CONTENT_TYPE.as_str());
    let body = to_bytes(response.into_body(), MAX_RESULT_BYTES)
        .await
        .map(|bytes| bytes.to_vec())
        .unwrap_or_default();
    Ok((status, content_type, body))
}

async fn finish(
    state: &AppState,
    id: &str,
    status: &str,
    result_status: u16,
    content_type: Option<&str>,
    body: &[u8],
) -> Result<(), ApiErr> {
    let sealed = if body.is_empty() {
        None
    } else {
        seal(body, &state.encryption_key)
            .map_err(|e| {
                error!(error = %e, "failed to seal an approval result");
            })
            .ok()
    };
    sqlx::query(
        "UPDATE approval_requests SET status = ?1, result_status = ?2, result_content_type = ?3, \
         result_body = ?4 WHERE id = ?5",
    )
    .bind(status)
    .bind(i64::from(result_status))
    .bind(content_type)
    .bind(sealed)
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(store_error(
        "Failed to keep the result of the approved call",
    ))?;
    Ok(())
}

/// `POST /v1/approval-requests/{id}/deny`.
pub async fn deny_approval_request(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<ApprovalRequest>, ApiErr> {
    require_person(&auth)?;
    let row = visible_row(&state, &auth, &id).await?;
    if row.get::<String, _>("status") != "pending" {
        return Err(not_pending());
    }
    // The token's owner may always say no to their own agent.
    let own = owns(&row, &auth.0.user_id);
    if !own && !can_approve(&state, &auth.0, &row).await {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "approval_not_allowed",
            "You cannot do this yourself, so you cannot decide on it",
        ));
    }
    let pool = &state.db;
    let now = now_unix();
    let denied = sqlx::query(
        "UPDATE approval_requests SET status = 'denied', decided_by = ?1, decided_at = ?2 \
         WHERE id = ?3 AND status = 'pending'",
    )
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(store_error("Failed to deny the request"))?;
    if denied.rows_affected() != 1 {
        return Err(not_pending());
    }
    let summary: String = row.get("summary");
    let token_name: String = row.get("token_name");
    if let Err(e) = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "approval_request_denied",
        "approval_request",
        Some(&id),
        Some(&format!("call={summary}, token={token_name}")),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for a denial");
    }
    let row = load_row(pool, &id)
        .await
        .map_err(store_error("Failed to load the approval request"))?
        .ok_or_else(not_pending)?;
    Ok(Json(to_view(&state, &row, Some(&auth.0)).await))
}

#[cfg(test)]
mod tests;
