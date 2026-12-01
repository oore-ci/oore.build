//! Sign in from another device (T6): the device flow `oore login` uses on a
//! machine without a browser session.
//!
//! 1. The device calls `POST /v1/auth/device/start` and shows the person a
//!    short `user_code` and a link to the approval page in the web app.
//! 2. A signed-in person opens the page, checks which device asks, picks
//!    what the token may do, and approves or denies.
//! 3. The device polls `POST /v1/auth/device/token`. The first poll after
//!    approval makes an API token of the approver's and answers it, once.
//!
//! The device code is stored hashed, and the token is made only when the
//! device picks it up, so no usable secret sits in the table.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::Json;
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use oore_contract::{
    ApiError, ApproveDeviceLoginRequest, CreateApiTokenResponse, DeviceLoginRequestSummary,
    DeviceLoginStatus, DeviceLoginTokenRequest, SetupState, StartDeviceLoginRequest,
    StartDeviceLoginResponse,
};
use rand::Rng;
use serde_json::json;
use sqlx::Row;
use sqlx::sqlite::SqliteRow;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::api_tokens::{
    TokenLimits, create_api_token, decode_abilities, decode_project_ids, encode_list,
    resolve_token_limits,
};
use crate::extractors::AuthUser;
use crate::rbac;
use crate::session::{Ability, AuthSource};
use crate::store::write_audit_log;
use crate::token::{DEFAULT_API_TOKEN_TTL_SECS, generate_token, hash_token};
use crate::util::{api_err, now_unix};

type ApiFailure = (StatusCode, Json<ApiError>);

/// How long a code works.
const CODE_TTL_SECS: i64 = 10 * 60;
/// Seconds a device waits between polls.
const POLL_INTERVAL_SECS: i64 = 5;
/// Polls this much early still count as on time, for clock and network
/// jitter.
const POLL_GRACE_MS: i64 = 500;
/// Letters for the user code: consonants only (RFC 8628 §6.1), so codes
/// read clearly and never spell words.
const USER_CODE_ALPHABET: &[u8] = b"BCDFGHJKLMNPQRSTVWXZ";
const USER_CODE_LEN: usize = 8;
const MAX_CLIENT_NAME_CHARS: usize = 100;
const MAX_USER_AGENT_CHARS: usize = 200;
/// The longest a device token may last.
const MAX_TOKEN_TTL_SECS: i64 = 366 * 86_400;
/// Decided and expired requests are kept this long, then removed.
const KEEP_FINISHED_SECS: i64 = 86_400;

/// Starts per address, and in total, per start window.
const START_WINDOW_SECS: i64 = 10 * 60;
const MAX_STARTS_PER_SOURCE: usize = 10;
const MAX_STARTS_TOTAL: usize = 200;
/// Codes that may wait for approval at once.
const MAX_PENDING: i64 = 500;
/// Polls per address per poll window, across all its codes.
const POLL_WINDOW_SECS: i64 = 60;
const MAX_POLLS_PER_SOURCE: usize = 60;
/// Addresses tracked at once; more are refused until old ones age out.
const MAX_TRACKED_SOURCES: usize = 10_000;

// ── Rate limits ──────────────────────────────────────────────────

/// In-memory limits on the two endpoints that need no sign-in.
#[derive(Default)]
pub struct DeviceLoginLimiter {
    inner: std::sync::Mutex<LimiterState>,
}

#[derive(Default)]
struct LimiterState {
    starts: VecDeque<i64>,
    source_starts: HashMap<IpAddr, VecDeque<i64>>,
    source_polls: HashMap<IpAddr, VecDeque<i64>>,
}

pub(crate) fn prune(times: &mut VecDeque<i64>, cutoff: i64) {
    while times.front().is_some_and(|at| *at <= cutoff) {
        times.pop_front();
    }
}

pub(crate) fn admit(
    map: &mut HashMap<IpAddr, VecDeque<i64>>,
    source: IpAddr,
    now: i64,
    window: i64,
    limit: usize,
) -> bool {
    let cutoff = now - window;
    if map.len() >= MAX_TRACKED_SOURCES {
        map.retain(|_, times| {
            prune(times, cutoff);
            !times.is_empty()
        });
    }
    if !map.contains_key(&source) && map.len() >= MAX_TRACKED_SOURCES {
        return false;
    }
    let times = map.entry(source).or_default();
    prune(times, cutoff);
    if times.len() >= limit {
        return false;
    }
    times.push_back(now);
    true
}

impl DeviceLoginLimiter {
    fn admit_start(&self, source: IpAddr, now: i64) -> bool {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        prune(&mut state.starts, now - START_WINDOW_SECS);
        if state.starts.len() >= MAX_STARTS_TOTAL {
            return false;
        }
        if !admit(
            &mut state.source_starts,
            source,
            now,
            START_WINDOW_SECS,
            MAX_STARTS_PER_SOURCE,
        ) {
            return false;
        }
        state.starts.push_back(now);
        true
    }

    fn admit_poll(&self, source: IpAddr, now: i64) -> bool {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        admit(
            &mut state.source_polls,
            source,
            now,
            POLL_WINDOW_SECS,
            MAX_POLLS_PER_SOURCE,
        )
    }
}

fn too_many(message: &str) -> ApiFailure {
    api_err(StatusCode::TOO_MANY_REQUESTS, "rate_limited", message)
}

// ── Helpers ──────────────────────────────────────────────────────

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

fn db_error(
    context: &'static str,
    message: &'static str,
) -> impl FnOnce(sqlx::Error) -> ApiFailure {
    move |e| {
        error!(error = %e, "{context}");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "db_error", message)
    }
}

fn generate_user_code() -> String {
    let mut rng = rand::rngs::OsRng;
    (0..USER_CODE_LEN)
        .map(|_| USER_CODE_ALPHABET[rng.gen_range(0..USER_CODE_ALPHABET.len())] as char)
        .collect()
}

/// `ABCDEFGH` as people read it: `ABCD-EFGH`.
fn display_user_code(code: &str) -> String {
    let (left, right) = code.split_at(code.len().min(USER_CODE_LEN / 2));
    format!("{left}-{right}")
}

/// The stored form of a code someone typed: case and dashes and spaces
/// ignored. `None` when it cannot be a code at all.
fn normalize_user_code(raw: &str) -> Option<String> {
    let code: String = raw
        .chars()
        .filter(|c| !matches!(c, '-' | ' ' | '\u{2010}'..='\u{2015}'))
        .map(|c| c.to_ascii_uppercase())
        .collect();
    (code.len() == USER_CODE_LEN && code.bytes().all(|b| USER_CODE_ALPHABET.contains(&b)))
        .then_some(code)
}

/// Printable text only, trimmed and cut to `max` characters.
fn clean_text(raw: &str, max: usize) -> String {
    raw.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

/// The approval page in the web app, on the origin people open it at.
async fn verification_url(state: &AppState) -> String {
    let origins = state.allowed_origins.read().await.clone();
    let public_url = state.public_url.read().await.clone();
    let origin =
        crate::integrations::github::preferred_frontend_origin(&origins, public_url.as_deref());
    format!("{}/device", origin.trim_end_matches('/'))
}

fn status_of(row: &SqliteRow, now: i64) -> DeviceLoginStatus {
    let status: String = row.get("status");
    let expires_at: i64 = row.get("expires_at");
    match status.as_str() {
        "denied" => DeviceLoginStatus::Denied,
        "consumed" => DeviceLoginStatus::Consumed,
        _ if expires_at <= now => DeviceLoginStatus::Expired,
        "approved" => DeviceLoginStatus::Approved,
        _ => DeviceLoginStatus::Pending,
    }
}

/// What a person may give a device token: the abilities their role holds.
fn grantable_abilities(role: &str) -> Vec<Ability> {
    Ability::implied_by_role(role)
}

fn summary(row: &SqliteRow, approver_role: &str, now: i64) -> DeviceLoginRequestSummary {
    DeviceLoginRequestSummary {
        user_code: display_user_code(&row.get::<String, _>("user_code")),
        client_name: row.get("client_name"),
        requester_ip: row.get("requester_ip"),
        requester_user_agent: row.get("requester_user_agent"),
        created_at: row.get("created_at"),
        expires_at: row.get("expires_at"),
        status: status_of(row, now),
        role: approver_role.to_string(),
        available_abilities: grantable_abilities(approver_role),
    }
}

/// A request row, found by the condition given.
macro_rules! select_request {
    ($condition:literal) => {
        concat!(
            "SELECT id, user_code, client_name, requester_ip, requester_user_agent, \
             created_at, expires_at, interval_secs, last_polled_at_ms, status, decided_by, \
             token_role, token_abilities, token_project_ids, token_expires_at, token_approval_abilities \
             FROM device_login_requests WHERE ",
            $condition
        )
    };
}

// ── Device endpoints (no sign-in) ────────────────────────────────

/// `POST /v1/auth/device/start`
pub async fn start(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Option<Json<StartDeviceLoginRequest>>,
) -> Result<Json<StartDeviceLoginResponse>, ApiFailure> {
    let source = crate::effective_client_ip(peer_addr, &headers);
    let now = now_unix();
    if !state.device_login.admit_start(source, now) {
        warn!(source_ip = %source, "device sign-in start rate limited");
        return Err(too_many(
            "Too many sign-in requests from this address. Wait a few minutes and try again.",
        ));
    }

    let setup_state = {
        let store = state.store.lock().await;
        store
            .load()
            .await
            .map_err(|e| {
                error!(error = %e, "failed to load setup state for device sign-in");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to load setup state",
                )
            })?
            .setup_state
    };
    if setup_state != SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "setup_incomplete",
            "Auth endpoints are only available after setup is complete",
        ));
    }

    let pool = &state.db;
    sqlx::query("DELETE FROM device_login_requests WHERE expires_at < ?1")
        .bind(now - KEEP_FINISHED_SECS)
        .execute(pool)
        .await
        .map_err(db_error(
            "failed to clean up device sign-in requests",
            "Failed to start sign-in",
        ))?;
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM device_login_requests WHERE status = 'pending' AND expires_at > ?1",
    )
    .bind(now)
    .fetch_one(pool)
    .await
    .map_err(db_error(
        "failed to count device sign-in requests",
        "Failed to start sign-in",
    ))?;
    if pending >= MAX_PENDING {
        return Err(api_err(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_pending",
            "Too many sign-in requests are waiting for approval. Try again later.",
        ));
    }

    let client_name = body
        .and_then(|Json(body)| body.client_name)
        .map(|name| clean_text(&name, MAX_CLIENT_NAME_CHARS))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "oore CLI".to_string());
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .map(|value| clean_text(value, MAX_USER_AGENT_CHARS))
        .filter(|value| !value.is_empty());
    let device_code = generate_token();
    let id = Uuid::new_v4().to_string();
    let expires_at = now + CODE_TTL_SECS;

    // A clash with a code kept from the last day is rare; try a few times.
    let mut user_code = None;
    for _ in 0..5 {
        let candidate = generate_user_code();
        let inserted = sqlx::query(
            "INSERT INTO device_login_requests \
               (id, device_code_hash, user_code, client_name, requester_ip, requester_user_agent, \
                created_at, expires_at, interval_secs) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
             ON CONFLICT(user_code) DO NOTHING",
        )
        .bind(&id)
        .bind(hash_token(&device_code))
        .bind(&candidate)
        .bind(&client_name)
        .bind(source.to_string())
        .bind(&user_agent)
        .bind(now)
        .bind(expires_at)
        .bind(POLL_INTERVAL_SECS)
        .execute(pool)
        .await
        .map_err(db_error(
            "failed to store device sign-in request",
            "Failed to start sign-in",
        ))?;
        if inserted.rows_affected() == 1 {
            user_code = Some(candidate);
            break;
        }
    }
    let Some(user_code) = user_code else {
        error!("could not find a free device sign-in code");
        return Err(api_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "code_unavailable",
            "Could not issue a sign-in code. Try again.",
        ));
    };

    info!(source_ip = %source, client_name = %client_name, "device sign-in started");
    let shown = display_user_code(&user_code);
    let verification_url = verification_url(&state).await;
    let verification_url_complete = format!("{verification_url}?code={shown}");
    Ok(Json(StartDeviceLoginResponse {
        device_code,
        user_code: shown,
        verification_url,
        verification_url_complete,
        expires_in: CODE_TTL_SECS,
        interval: POLL_INTERVAL_SECS,
    }))
}

/// `POST /v1/auth/device/token`
pub async fn poll(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<DeviceLoginTokenRequest>,
) -> Result<Json<CreateApiTokenResponse>, ApiFailure> {
    let source = crate::effective_client_ip(peer_addr, &headers);
    let now = now_unix();
    if !state.device_login.admit_poll(source, now) {
        warn!(source_ip = %source, "device sign-in polls rate limited");
        return Err(too_many(
            "Too many polls from this address. Wait a minute and try again.",
        ));
    }

    let pool = &state.db;
    let row = sqlx::query(select_request!("device_code_hash = ?1"))
        .bind(hash_token(req.device_code.trim()))
        .fetch_optional(pool)
        .await
        .map_err(db_error(
            "failed to load device sign-in request",
            "Failed to check sign-in",
        ))?
        .ok_or_else(|| {
            api_err(
                StatusCode::BAD_REQUEST,
                "invalid_device_code",
                "This device code is not known. Run `oore login` again.",
            )
        })?;
    let id: String = row.get("id");

    // Too soon after the last poll: slow down, and count this poll as the
    // last one so hammering keeps getting slowed down.
    let polled_ms = now_ms();
    let last_polled: Option<i64> = row.get("last_polled_at_ms");
    let interval_ms = row.get::<i64, _>("interval_secs") * 1000;
    sqlx::query("UPDATE device_login_requests SET last_polled_at_ms = ?1 WHERE id = ?2")
        .bind(polled_ms)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(db_error(
            "failed to record device sign-in poll",
            "Failed to check sign-in",
        ))?;
    if last_polled.is_some_and(|last| polled_ms - last < interval_ms - POLL_GRACE_MS) {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "slow_down",
            "Polling too fast. Wait longer between polls.",
        ));
    }

    match status_of(&row, now) {
        DeviceLoginStatus::Pending => Err(api_err(
            StatusCode::BAD_REQUEST,
            "authorization_pending",
            "Waiting for someone to approve the code in the browser.",
        )),
        DeviceLoginStatus::Denied => Err(api_err(
            StatusCode::BAD_REQUEST,
            "access_denied",
            "The sign-in was denied in the browser.",
        )),
        DeviceLoginStatus::Expired => Err(api_err(
            StatusCode::BAD_REQUEST,
            "expired_token",
            "The code expired. Run `oore login` again.",
        )),
        DeviceLoginStatus::Consumed => Err(api_err(
            StatusCode::BAD_REQUEST,
            "expired_token",
            "The code was already used. Run `oore login` again.",
        )),
        DeviceLoginStatus::Approved => issue_token(&state, &row, now).await.map(Json),
    }
}

/// Makes the approved token and marks the request used, in one transaction,
/// so two polls racing cannot both get a token.
async fn issue_token(
    state: &AppState,
    row: &SqliteRow,
    now: i64,
) -> Result<CreateApiTokenResponse, ApiFailure> {
    let id: String = row.get("id");
    let Some(approver) = row.get::<Option<String>, _>("decided_by") else {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "expired_token",
            "The person who approved this code is gone. Run `oore login` again.",
        ));
    };
    let name: String = row.get("client_name");
    let role: String = row.get("token_role");
    let expires_at: Option<i64> = row.get("token_expires_at");
    let abilities = decode_abilities(row.get::<Option<String>, _>("token_abilities").as_deref())
        .unwrap_or_else(|| crate::api_tokens::DEFAULT_ABILITIES.to_vec());
    let project_ids =
        decode_project_ids(row.get::<Option<String>, _>("token_project_ids").as_deref());
    let approval_abilities = crate::api_tokens::decode_approval_abilities(
        row.get::<Option<String>, _>("token_approval_abilities")
            .as_deref(),
        &abilities,
    );
    let limits = TokenLimits {
        abilities: Some(abilities.clone()),
        project_ids: project_ids.clone(),
        approval_abilities,
    };

    let failed = db_error("failed to issue device sign-in token", "Failed to sign in");
    let mut tx = state.db.begin().await.map_err(db_error(
        "failed to start device sign-in transaction",
        "Failed to sign in",
    ))?;
    let claimed = sqlx::query(
        "UPDATE device_login_requests SET status = 'consumed', consumed_at = ?1 \
         WHERE id = ?2 AND status = 'approved' AND expires_at > ?1",
    )
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(db_error(
        "failed to claim device sign-in request",
        "Failed to sign in",
    ))?;
    if claimed.rows_affected() != 1 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "expired_token",
            "The code was already used. Run `oore login` again.",
        ));
    }
    let created = create_api_token(&mut *tx, &approver, &name, &role, expires_at, &limits)
        .await
        .map_err(failed)?;
    sqlx::query("UPDATE device_login_requests SET api_token_id = ?1 WHERE id = ?2")
        .bind(&created.id)
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(db_error(
            "failed to link device sign-in token",
            "Failed to sign in",
        ))?;
    tx.commit().await.map_err(db_error(
        "failed to commit device sign-in token",
        "Failed to sign in",
    ))?;

    let details = json!({
        "name": name,
        "role": role,
        "prefix": created.prefix,
        "abilities": abilities.iter().map(|a| a.as_str()).collect::<Vec<_>>().join(" "),
        "via": "device sign-in",
    });
    if let Err(e) = write_audit_log(
        &state.db,
        Some(&approver),
        "api_token_created",
        "api_token",
        Some(&created.id),
        Some(&details.to_string()),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for device sign-in token");
    }
    info!(user_id = %approver, token_id = %created.id, "device sign-in token issued");

    Ok(CreateApiTokenResponse {
        id: created.id,
        name,
        prefix: created.prefix,
        role,
        created_at: created.created_at,
        expires_at,
        abilities,
        project_ids,
        approval_abilities: limits.approval_abilities,
        token: created.token,
    })
}

// ── Approval page endpoints (signed-in people) ───────────────────

/// Only a person in a browser session may approve: an API token must not be
/// able to mint more tokens through a side door.
async fn require_person(state: &AppState, auth: &AuthUser) -> Result<(), ApiFailure> {
    if auth.0.auth_source != AuthSource::Session || auth.0.token.is_some() {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "session_required",
            "Approve sign-in requests in the web app, signed in as yourself. API tokens cannot.",
        ));
    }
    rbac::check_permission(&state.enforcer, &auth.0.role, "api_tokens", "write").await
}

async fn load_by_user_code(state: &AppState, raw: &str) -> Result<SqliteRow, ApiFailure> {
    let not_found = || {
        api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "No sign-in request has this code. Check the code on the device.",
        )
    };
    let code = normalize_user_code(raw).ok_or_else(not_found)?;
    sqlx::query(select_request!("user_code = ?1"))
        .bind(&code)
        .fetch_optional(&state.db)
        .await
        .map_err(db_error(
            "failed to load device sign-in request",
            "Failed to load the sign-in request",
        ))?
        .ok_or_else(not_found)
}

fn require_pending(row: &SqliteRow, now: i64) -> Result<(), ApiFailure> {
    let message = match status_of(row, now) {
        DeviceLoginStatus::Pending => return Ok(()),
        DeviceLoginStatus::Expired => "This code expired. Run `oore login` again on the device.",
        DeviceLoginStatus::Denied => "This code was already denied.",
        DeviceLoginStatus::Approved | DeviceLoginStatus::Consumed => {
            "This code was already approved."
        }
    };
    Err(api_err(
        StatusCode::CONFLICT,
        "device_login_not_pending",
        message,
    ))
}

/// `GET /v1/auth/device/requests/{user_code}`
pub async fn get_request(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(user_code): Path<String>,
) -> Result<Json<DeviceLoginRequestSummary>, ApiFailure> {
    require_person(&state, &auth).await?;
    let row = load_by_user_code(&state, &user_code).await?;
    Ok(Json(summary(&row, &auth.0.role, now_unix())))
}

/// `POST /v1/auth/device/requests/{user_code}/approve`
pub async fn approve(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(user_code): Path<String>,
    body: Option<Json<ApproveDeviceLoginRequest>>,
) -> Result<Json<DeviceLoginRequestSummary>, ApiFailure> {
    require_person(&state, &auth).await?;
    let req = body.map(|Json(body)| body).unwrap_or_default();
    let now = now_unix();
    let row = load_by_user_code(&state, &user_code).await?;
    require_pending(&row, now)?;

    // Never more than the approver's own role holds.
    let grantable = grantable_abilities(&auth.0.role);
    if let Some(extra) = req
        .abilities
        .iter()
        .flatten()
        .find(|ability| !grantable.contains(ability))
    {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "ability_escalation",
            format!(
                "Your role cannot give the '{}' ability, because it does not hold it",
                extra.as_str()
            ),
        ));
    }
    let limits = resolve_token_limits(
        &state.db,
        &auth.0,
        req.abilities.as_deref(),
        req.project_ids.as_deref(),
        req.approval_abilities.as_deref(),
    )
    .await?;
    let abilities = limits.abilities.clone().unwrap_or_default();
    let expires_at = req.expires_at.unwrap_or(now + DEFAULT_API_TOKEN_TTL_SECS);
    if expires_at <= now || expires_at > now + MAX_TOKEN_TTL_SECS {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_expiry",
            "Token expiry must be in the future and within a year",
        ));
    }

    let id: String = row.get("id");
    let updated = sqlx::query(
        "UPDATE device_login_requests SET status = 'approved', decided_by = ?1, decided_at = ?2, \
           token_role = ?3, token_abilities = ?4, token_project_ids = ?5, token_expires_at = ?6, \
           token_approval_abilities = ?8 \
         WHERE id = ?7 AND status = 'pending' AND expires_at > ?2",
    )
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&auth.0.role)
    .bind(encode_list(abilities.iter().map(|a| a.as_str())))
    .bind(encode_list(limits.project_ids.iter().map(String::as_str)))
    .bind(expires_at)
    .bind(&id)
    .bind(
        (!limits.approval_abilities.is_empty())
            .then(|| encode_list(limits.approval_abilities.iter().map(|a| a.as_str()))),
    )
    .execute(&state.db)
    .await
    .map_err(db_error(
        "failed to approve device sign-in request",
        "Failed to approve the sign-in request",
    ))?;
    if updated.rows_affected() != 1 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "device_login_not_pending",
            "This code was already approved, denied or expired.",
        ));
    }

    let client_name: String = row.get("client_name");
    let details = json!({
        "client_name": client_name,
        "ip": row.get::<Option<String>, _>("requester_ip"),
        "role": auth.0.role,
        "abilities": abilities.iter().map(|a| a.as_str()).collect::<Vec<_>>().join(" "),
        "projects": limits.project_ids.join(" "),
        "ask_first": limits.approval_abilities.iter().map(|a| a.as_str()).collect::<Vec<_>>().join(" "),
        "expires_at": expires_at,
    });
    if let Err(e) = write_audit_log(
        &state.db,
        Some(&auth.0.user_id),
        "device_login_approved",
        "auth",
        Some(&id),
        Some(&details.to_string()),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for device sign-in approval");
    }
    info!(user_id = %auth.0.user_id, request_id = %id, "device sign-in approved");

    let row = load_by_user_code(&state, &user_code).await?;
    Ok(Json(summary(&row, &auth.0.role, now)))
}

/// `POST /v1/auth/device/requests/{user_code}/deny`
pub async fn deny(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(user_code): Path<String>,
) -> Result<Json<DeviceLoginRequestSummary>, ApiFailure> {
    require_person(&state, &auth).await?;
    let now = now_unix();
    let row = load_by_user_code(&state, &user_code).await?;
    require_pending(&row, now)?;
    let id: String = row.get("id");
    let updated = sqlx::query(
        "UPDATE device_login_requests SET status = 'denied', decided_by = ?1, decided_at = ?2 \
         WHERE id = ?3 AND status = 'pending'",
    )
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&id)
    .execute(&state.db)
    .await
    .map_err(db_error(
        "failed to deny device sign-in request",
        "Failed to deny the sign-in request",
    ))?;
    if updated.rows_affected() != 1 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "device_login_not_pending",
            "This code was already approved, denied or expired.",
        ));
    }
    let details = json!({
        "client_name": row.get::<String, _>("client_name"),
        "ip": row.get::<Option<String>, _>("requester_ip"),
    });
    if let Err(e) = write_audit_log(
        &state.db,
        Some(&auth.0.user_id),
        "device_login_denied",
        "auth",
        Some(&id),
        Some(&details.to_string()),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for device sign-in denial");
    }
    info!(user_id = %auth.0.user_id, request_id = %id, "device sign-in denied");

    let row = load_by_user_code(&state, &user_code).await?;
    Ok(Json(summary(&row, &auth.0.role, now)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use sqlx::SqlitePool;

    struct Daemon {
        base: String,
        admin: String,
        developer: String,
        pool: SqlitePool,
        client: reqwest::Client,
        _dir: tempfile::TempDir,
    }

    impl Daemon {
        async fn call(
            &self,
            method: &str,
            token: Option<&str>,
            path: &str,
            body: Option<Value>,
        ) -> (u16, Value) {
            let url = format!("{}{path}", self.base);
            let mut request = match method {
                "GET" => self.client.get(url),
                _ => self.client.post(url),
            };
            if let Some(token) = token {
                request = request.bearer_auth(token);
            }
            if let Some(body) = body {
                request = request.json(&body);
            }
            let response = request.send().await.unwrap();
            let status = response.status().as_u16();
            (status, response.json().await.unwrap_or(Value::Null))
        }

        async fn start(&self) -> Value {
            let (status, body) = self
                .call(
                    "POST",
                    None,
                    "/v1/auth/device/start",
                    Some(json!({"client_name": "oore CLI on build-box"})),
                )
                .await;
            assert_eq!(status, 200, "{body}");
            body
        }

        async fn poll(&self, device_code: &str) -> (u16, Value) {
            self.call(
                "POST",
                None,
                "/v1/auth/device/token",
                Some(json!({"device_code": device_code})),
            )
            .await
        }

        /// Forget the last poll, so the next one is on time without waiting.
        async fn rewind_poll(&self) {
            sqlx::query("UPDATE device_login_requests SET last_polled_at_ms = NULL")
                .execute(&self.pool)
                .await
                .unwrap();
        }
    }

    async fn daemon() -> Daemon {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::SetupStore::connect(dir.path().join("data/oore.db"))
            .await
            .unwrap();
        let mut setup = store.init_if_missing().await.unwrap();
        setup.setup_state = SetupState::Ready;
        store.save(&setup).await.unwrap();
        let pool = store.pool().clone();
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('adm', 'admin@example.com', 'adm', 'admin', 0, 0), \
                    ('dev', 'dev@example.com', 'dev', 'developer', 0, 0)",
            "INSERT INTO projects (id, name, created_by, created_at, updated_at) \
             VALUES ('p1', 'Kite', 'adm', 0, 0), ('p2', 'Coin', 'adm', 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        let sessions = crate::session::SessionStore::new(pool.clone());
        let admin = sessions.create_session("adm", 3600).await.unwrap();
        let developer = sessions.create_session("dev", 3600).await.unwrap();
        let metrics = crate::observability::metrics_builder()
            .build_recorder()
            .handle();
        let router = crate::build_router(store, vec![7u8; 32], metrics)
            .await
            .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap()
        });
        Daemon {
            base,
            admin,
            developer,
            pool,
            client: reqwest::Client::new(),
            _dir: dir,
        }
    }

    fn path(code: &Value, action: &str) -> String {
        let code = code.as_str().unwrap();
        format!("/v1/auth/device/requests/{code}{action}")
    }

    async fn audit_actions(pool: &SqlitePool) -> Vec<String> {
        sqlx::query_scalar("SELECT action FROM audit_logs ORDER BY id")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[test]
    fn user_codes_are_read_forgivingly() {
        let code = generate_user_code();
        assert_eq!(code.len(), 8);
        assert_eq!(normalize_user_code(&code).as_deref(), Some(code.as_str()));
        let shown = display_user_code(&code);
        assert_eq!(normalize_user_code(&shown.to_lowercase()), Some(code));
        assert_eq!(normalize_user_code("BCDF-GHJ"), None);
        assert_eq!(
            normalize_user_code("ABCD-EFGH"),
            None,
            "vowels are never used"
        );
        assert_eq!(clean_text("  a\u{0}b \n c  ", 100), "a b c");
    }

    #[tokio::test]
    async fn start_and_the_meta_feature() {
        let d = daemon().await;
        let (_, meta) = d.call("GET", None, "/v1/meta", None).await;
        assert!(
            meta["features"]
                .as_array()
                .unwrap()
                .contains(&json!("device_login"))
        );

        let start = d.start().await;
        let code = start["user_code"].as_str().unwrap();
        assert_eq!(code.len(), 9);
        assert_eq!(&code[4..5], "-");
        assert_eq!(start["interval"], json!(5));
        assert_eq!(start["expires_in"], json!(600));
        let url = start["verification_url"].as_str().unwrap();
        assert!(url.ends_with("/device"), "{url}");
        assert_eq!(
            start["verification_url_complete"].as_str().unwrap(),
            format!("{url}?code={code}")
        );
        // Only the hash of the device code is stored.
        let stored: String =
            sqlx::query_scalar("SELECT device_code_hash FROM device_login_requests")
                .fetch_one(&d.pool)
                .await
                .unwrap();
        assert_eq!(stored, hash_token(start["device_code"].as_str().unwrap()));

        // The approval page sees which device asks.
        let (status, request) = d
            .call("GET", Some(&d.admin), &path(&start["user_code"], ""), None)
            .await;
        assert_eq!(status, 200, "{request}");
        assert_eq!(request["client_name"], json!("oore CLI on build-box"));
        assert_eq!(request["requester_ip"], json!("127.0.0.1"));
        assert_eq!(request["status"], json!("pending"));
        // Typed in lower case without the dash works too.
        let typed = code.replace('-', "").to_lowercase();
        let (status, _) = d
            .call(
                "GET",
                Some(&d.admin),
                &format!("/v1/auth/device/requests/{typed}"),
                None,
            )
            .await;
        assert_eq!(status, 200);
        let (status, _) = d
            .call(
                "GET",
                Some(&d.admin),
                "/v1/auth/device/requests/BBBB-BBBB",
                None,
            )
            .await;
        assert_eq!(status, 404);
        // Signed out: no.
        let (status, _) = d
            .call("GET", None, &path(&start["user_code"], ""), None)
            .await;
        assert_eq!(status, 401);
    }

    #[tokio::test]
    async fn poll_pending_slow_down_and_deny() {
        let d = daemon().await;
        let start = d.start().await;
        let device_code = start["device_code"].as_str().unwrap();

        let (status, body) = d.poll(device_code).await;
        assert_eq!(
            (status, body["code"].clone()),
            (400, json!("authorization_pending"))
        );
        let (status, body) = d.poll(device_code).await;
        assert_eq!((status, body["code"].clone()), (400, json!("slow_down")));
        let (status, body) = d.poll("not-a-code").await;
        assert_eq!(
            (status, body["code"].clone()),
            (400, json!("invalid_device_code"))
        );

        let (status, denied) = d
            .call(
                "POST",
                Some(&d.admin),
                &path(&start["user_code"], "/deny"),
                None,
            )
            .await;
        assert_eq!(status, 200, "{denied}");
        assert_eq!(denied["status"], json!("denied"));
        d.rewind_poll().await;
        let (status, body) = d.poll(device_code).await;
        assert_eq!(
            (status, body["code"].clone()),
            (400, json!("access_denied"))
        );
        // A denied code cannot be approved after all.
        let (status, _) = d
            .call(
                "POST",
                Some(&d.admin),
                &path(&start["user_code"], "/approve"),
                Some(json!({})),
            )
            .await;
        assert_eq!(status, 409);
        assert!(
            audit_actions(&d.pool)
                .await
                .contains(&"device_login_denied".to_string())
        );
    }

    #[tokio::test]
    async fn approve_then_the_first_poll_gets_a_working_token_once() {
        let d = daemon().await;
        let start = d.start().await;
        let device_code = start["device_code"].as_str().unwrap();

        let (status, approved) = d
            .call(
                "POST",
                Some(&d.admin),
                &path(&start["user_code"], "/approve"),
                Some(json!({"abilities": ["build"], "project_ids": ["p1"]})),
            )
            .await;
        assert_eq!(status, 200, "{approved}");
        assert_eq!(approved["status"], json!("approved"));

        let (status, issued) = d.poll(device_code).await;
        assert_eq!(status, 200, "{issued}");
        let token = issued["token"].as_str().unwrap();
        assert!(token.starts_with("oore_"));
        assert_eq!(issued["name"], json!("oore CLI on build-box"));
        assert_eq!(issued["abilities"], json!(["read", "build"]));
        assert_eq!(issued["project_ids"], json!(["p1"]));
        assert_eq!(issued["role"], json!("admin"));
        let expires_at = issued["expires_at"].as_i64().unwrap();
        assert!((expires_at - now_unix() - DEFAULT_API_TOKEN_TTL_SECS).abs() < 60);

        // The token works, belongs to the approver, and reaches only p1.
        let (status, me) = d.call("GET", Some(token), "/v1/users/me", None).await;
        assert_eq!(status, 200, "{me}");
        assert_eq!(me["user"]["email"], json!("admin@example.com"));
        assert_eq!(
            d.call("GET", Some(token), "/v1/projects/p1", None).await.0,
            200
        );
        assert_eq!(
            d.call("GET", Some(token), "/v1/projects/p2", None).await.0,
            404
        );

        // Only once.
        d.rewind_poll().await;
        let (status, body) = d.poll(device_code).await;
        assert_eq!(
            (status, body["code"].clone()),
            (400, json!("expired_token"))
        );

        // It shows in the token list and can be revoked there.
        let (_, list) = d.call("GET", Some(&d.admin), "/v1/api-tokens", None).await;
        let listed = list["tokens"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == issued["id"])
            .expect("device token is listed");
        assert_eq!(listed["name"], json!("oore CLI on build-box"));
        let (status, _) = d
            .client
            .delete(format!(
                "{}/v1/api-tokens/{}",
                d.base,
                issued["id"].as_str().unwrap()
            ))
            .bearer_auth(&d.admin)
            .send()
            .await
            .map(|r| (r.status().as_u16(), ()))
            .unwrap();
        assert_eq!(status, 200);
        assert_eq!(
            d.call("GET", Some(token), "/v1/users/me", None).await.0,
            401
        );

        let actions = audit_actions(&d.pool).await;
        assert!(actions.contains(&"device_login_approved".to_string()));
        assert!(actions.contains(&"api_token_created".to_string()));
        // The plaintext is nowhere in the table.
        let leaked: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM device_login_requests WHERE \
             instr(COALESCE(token_abilities, '') || device_code_hash || COALESCE(api_token_id, ''), ?1) > 0",
        )
        .bind(token)
        .fetch_one(&d.pool)
        .await
        .unwrap();
        assert_eq!(leaked, 0);
    }

    #[tokio::test]
    async fn expired_codes_answer_expired_token() {
        let d = daemon().await;
        let start = d.start().await;
        sqlx::query("UPDATE device_login_requests SET expires_at = 1")
            .execute(&d.pool)
            .await
            .unwrap();
        let (status, body) = d.poll(start["device_code"].as_str().unwrap()).await;
        assert_eq!(
            (status, body["code"].clone()),
            (400, json!("expired_token"))
        );
        let (status, request) = d
            .call("GET", Some(&d.admin), &path(&start["user_code"], ""), None)
            .await;
        assert_eq!((status, request["status"].clone()), (200, json!("expired")));
        let (status, body) = d
            .call(
                "POST",
                Some(&d.admin),
                &path(&start["user_code"], "/approve"),
                Some(json!({})),
            )
            .await;
        assert_eq!(
            (status, body["code"].clone()),
            (409, json!("device_login_not_pending"))
        );
    }

    #[tokio::test]
    async fn nobody_hands_out_more_than_they_have() {
        let d = daemon().await;
        let start = d.start().await;
        let approve = path(&start["user_code"], "/approve");

        // A developer's role does not hold release_manage.
        let (status, body) = d
            .call(
                "POST",
                Some(&d.developer),
                &approve,
                Some(json!({"abilities": ["release_manage"]})),
            )
            .await;
        assert_eq!(
            (status, body["code"].clone()),
            (403, json!("ability_escalation"))
        );
        // Unknown apps and silly expiries are refused.
        let (status, _) = d
            .call(
                "POST",
                Some(&d.admin),
                &approve,
                Some(json!({"project_ids": ["nope"]})),
            )
            .await;
        assert_eq!(status, 400);
        let (status, _) = d
            .call(
                "POST",
                Some(&d.admin),
                &approve,
                Some(json!({"expires_at": 1})),
            )
            .await;
        assert_eq!(status, 400);

        // An API token, even an admin's with every ability, cannot approve.
        let (status, created) = d
            .call(
                "POST",
                Some(&d.admin),
                "/v1/api-tokens",
                Some(json!({"name": "agent", "role": "admin", "abilities": ["build", "release_operate", "release_manage", "manage"]})),
            )
            .await;
        assert_eq!(status, 200, "{created}");
        let api_token = created["token"].as_str().unwrap();
        for (method, action) in [("GET", ""), ("POST", "/approve"), ("POST", "/deny")] {
            let (status, body) = d
                .call(
                    method,
                    Some(api_token),
                    &path(&start["user_code"], action),
                    (method == "POST").then(|| json!({})),
                )
                .await;
            assert_eq!(
                (status, body["code"].clone()),
                (403, json!("session_required")),
                "{method} {action}"
            );
        }

        // Still pending after all that, and a developer may approve within
        // their role: the token is theirs.
        let (status, _) = d
            .call(
                "POST",
                Some(&d.developer),
                &approve,
                Some(json!({"abilities": ["build", "release_operate"]})),
            )
            .await;
        assert_eq!(status, 200);
        let (status, issued) = d.poll(start["device_code"].as_str().unwrap()).await;
        assert_eq!(status, 200, "{issued}");
        assert_eq!(issued["role"], json!("developer"));
        assert_eq!(
            issued["abilities"],
            json!(["read", "build", "release_operate"])
        );
        let owner: String = sqlx::query_scalar("SELECT created_by FROM api_tokens WHERE id = ?1")
            .bind(issued["id"].as_str().unwrap())
            .fetch_one(&d.pool)
            .await
            .unwrap();
        assert_eq!(owner, "dev");
    }

    #[tokio::test]
    async fn starts_are_rate_limited_per_address() {
        let d = daemon().await;
        for _ in 0..MAX_STARTS_PER_SOURCE {
            d.start().await;
        }
        let (status, body) = d
            .call("POST", None, "/v1/auth/device/start", Some(json!({})))
            .await;
        assert_eq!((status, body["code"].clone()), (429, json!("rate_limited")));
    }

    #[test]
    fn polls_are_rate_limited_per_address() {
        let limiter = DeviceLoginLimiter::default();
        let ip: IpAddr = "10.0.0.1".parse().unwrap();
        for _ in 0..MAX_POLLS_PER_SOURCE {
            assert!(limiter.admit_poll(ip, 100));
        }
        assert!(!limiter.admit_poll(ip, 100));
        assert!(limiter.admit_poll("10.0.0.2".parse().unwrap(), 100));
        assert!(limiter.admit_poll(ip, 100 + POLL_WINDOW_SECS + 1));
    }
}
