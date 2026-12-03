//! OAuth sign-in to the MCP server, for hosted chat clients that cannot
//! take a pasted API token (M7). Follows the authorization part of MCP
//! revision 2026-07-28: OAuth 2.1 authorization code with PKCE (S256 only),
//! protected resource metadata (RFC 9728), authorization server metadata
//! (RFC 8414), resource indicators (RFC 8707), `iss` in the authorization
//! response (RFC 9207) and Client ID Metadata Documents for client identity.
//! Dynamic client registration is deprecated in that revision and not
//! offered.
//!
//! 1. `/mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata=..`.
//!    The client reads the metadata documents under `/.well-known/`.
//! 2. The client sends the person's browser to `GET /oauth/authorize`. The
//!    daemon fetches the client's metadata document, checks the request and
//!    stores it, then sends the browser to the consent page in the web app.
//! 3. A signed-in person approves or denies it there, through
//!    `/v1/mcp/oauth/requests/{request}/approve` or `/deny`. Approving makes
//!    a single-use code bound to the client, redirect URI, PKCE challenge,
//!    resource and the chosen limits. The page sends the browser back to the
//!    client.
//! 4. The client trades the code at `POST /oauth/token` for an Oore API
//!    token of the approver's, named "<client name> (MCP)", which shows in
//!    Settings > API tokens and is revoked there.
//!
//! No refresh tokens: the access token is an ordinary API token that lasts
//! as long as the person chose (90 days unless they chose otherwise). When it
//! expires or is revoked, `/mcp` answers 401 again and the client signs in
//! again. Everything here answers 404 while MCP is off.

mod client_metadata;

#[cfg(test)]
pub(crate) use client_metadata::allow_origin_for_tests;

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine;
use oore_contract::{
    ApiError, ApproveMcpOAuthRequest, McpOAuthDecision, McpOAuthRequestStatus,
    McpOAuthRequestSummary, SetupState,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;
use tracing::{error, info, warn};
use url::Url;
use uuid::Uuid;

use crate::AppState;
use crate::api_tokens::{
    TokenLimits, create_api_token, decode_abilities, decode_project_ids, encode_list,
    resolve_token_limits,
};
use crate::device_login::{admit, prune};
use crate::extractors::AuthUser;
use crate::rbac;
use crate::session::{Ability, AuthSource};
use crate::store::write_audit_log;
use crate::token::{DEFAULT_API_TOKEN_TTL_SECS, generate_token, hash_token};
use crate::util::{api_err, now_unix};

use client_metadata::{ClientCache, is_loopback_url};

type ApiFailure = (StatusCode, Json<ApiError>);

pub const PROTECTED_RESOURCE_PATH: &str = "/.well-known/oauth-protected-resource";
const AUTHORIZE_PATH: &str = "/oauth/authorize";
const TOKEN_PATH: &str = "/oauth/token";
/// The consent page in the web app.
const CONSENT_PAGE_PATH: &str = "/connect";
const DOCS_URL: &str = "https://docs.oore.build/build/automate/mcp";

/// How long the person has to decide on the consent page.
const REQUEST_TTL_SECS: i64 = 10 * 60;
/// How long an authorization code works. The client trades it straight
/// after the browser comes back.
const CODE_TTL_SECS: i64 = 2 * 60;
/// The longest a token may last.
const MAX_TOKEN_TTL_SECS: i64 = 366 * 86_400;
/// Finished and expired requests are kept this long, then removed.
const KEEP_FINISHED_SECS: i64 = 86_400;
/// Requests that may wait for a decision at once.
const MAX_PENDING: i64 = 500;
const MAX_STATE_CHARS: usize = 1024;
const MAX_TOKEN_BODY_BYTES: usize = 16 * 1024;

/// Authorization requests per address, and in total, per window.
const AUTHORIZE_WINDOW_SECS: i64 = 10 * 60;
const MAX_AUTHORIZE_PER_SOURCE: usize = 30;
const MAX_AUTHORIZE_TOTAL: usize = 300;
/// Token requests per address per window.
const TOKEN_WINDOW_SECS: i64 = 60;
const MAX_TOKEN_PER_SOURCE: usize = 30;

// ── Shared state ─────────────────────────────────────────────────

/// Rate limits on the endpoints that need no sign-in, and the cache of
/// client metadata documents.
#[derive(Default)]
pub struct OAuthState {
    limits: std::sync::Mutex<Limits>,
    clients: ClientCache,
}

#[derive(Default)]
struct Limits {
    authorize_total: VecDeque<i64>,
    authorize: HashMap<IpAddr, VecDeque<i64>>,
    token: HashMap<IpAddr, VecDeque<i64>>,
}

impl OAuthState {
    fn admit_authorize(&self, source: IpAddr, now: i64) -> bool {
        let mut limits = self.limits.lock().unwrap_or_else(|e| e.into_inner());
        prune(&mut limits.authorize_total, now - AUTHORIZE_WINDOW_SECS);
        if limits.authorize_total.len() >= MAX_AUTHORIZE_TOTAL {
            return false;
        }
        if !admit(
            &mut limits.authorize,
            source,
            now,
            AUTHORIZE_WINDOW_SECS,
            MAX_AUTHORIZE_PER_SOURCE,
        ) {
            return false;
        }
        limits.authorize_total.push_back(now);
        true
    }

    fn admit_token(&self, source: IpAddr, now: i64) -> bool {
        let mut limits = self.limits.lock().unwrap_or_else(|e| e.into_inner());
        admit(
            &mut limits.token,
            source,
            now,
            TOKEN_WINDOW_SECS,
            MAX_TOKEN_PER_SOURCE,
        )
    }
}

// ── Addresses ────────────────────────────────────────────────────

/// This daemon's address as clients reach it: the External Access public
/// URL when one is set, otherwise `http://` and the `Host` the request came
/// in on (for a daemon used on this computer or a private network). It is
/// both the OAuth issuer and the base of the MCP resource URL.
pub async fn issuer(state: &AppState, headers: &HeaderMap) -> Option<String> {
    if let Some(public_url) = state.public_url.read().await.clone() {
        let trimmed = public_url.trim().trim_end_matches('/');
        if Url::parse(trimmed).is_ok() {
            return Some(trimmed.to_string());
        }
    }
    let host = headers.get(header::HOST)?.to_str().ok()?;
    let valid = !host.is_empty()
        && host.len() <= 255
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'));
    valid.then(|| format!("http://{}", host.to_ascii_lowercase()))
}

fn resource_for(issuer: &str) -> String {
    format!("{issuer}{}", super::PATH)
}

/// The protected resource metadata URL for `/mcp`, for `WWW-Authenticate`.
pub fn resource_metadata_url(issuer: &str) -> String {
    format!("{issuer}{PROTECTED_RESOURCE_PATH}{}", super::PATH)
}

/// The issuer a stored request belongs to: its resource without `/mcp`.
fn issuer_of_resource(resource: &str) -> &str {
    resource.strip_suffix(super::PATH).unwrap_or(resource)
}

/// A resource indicator in the form compared: scheme and host in lower
/// case (MCP asks servers to accept either case), no trailing slash, no
/// fragment.
fn canonical_resource(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    if url.fragment().is_some() || url.host().is_none() {
        return None;
    }
    Some(url.as_str().trim_end_matches('/').to_string())
}

/// The consent page for a request, on the web app's origin.
async fn consent_url(state: &AppState, request: &str) -> String {
    let origins = state.allowed_origins.read().await.clone();
    let public_url = state.public_url.read().await.clone();
    let origin =
        crate::integrations::github::preferred_frontend_origin(&origins, public_url.as_deref());
    format!(
        "{}{CONSENT_PAGE_PATH}?request={request}",
        origin.trim_end_matches('/')
    )
}

/// `redirect_uri` with these parameters added to its query.
fn with_params(redirect_uri: &str, params: &[(&str, Option<&str>)]) -> String {
    let Ok(mut url) = Url::parse(redirect_uri) else {
        return redirect_uri.to_string();
    };
    {
        let mut query = url.query_pairs_mut();
        for (name, value) in params {
            if let Some(value) = value {
                query.append_pair(name, value);
            }
        }
    }
    url.to_string()
}

fn host_of(raw: &str) -> String {
    Url::parse(raw)
        .ok()
        .and_then(|url| {
            let host = url.host_str()?.to_string();
            Some(match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host,
            })
        })
        .unwrap_or_default()
}

// ── Protocol router ──────────────────────────────────────────────

/// The OAuth protocol endpoints. They are not REST operations, sit outside
/// the API's layers like `/mcp`, and allow any origin (no cookies are
/// involved), so browser-based MCP clients can read the metadata and trade
/// codes.
pub fn router(state: Arc<AppState>) -> Router {
    let cors = tower_http::cors::CorsLayer::new()
        .allow_origin(tower_http::cors::Any)
        .allow_methods([axum::http::Method::GET, axum::http::Method::POST])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
        .expose_headers([header::WWW_AUTHENTICATE]);
    // Paths written out so the route and spec check sees them.
    Router::new()
        .route(
            "/.well-known/oauth-protected-resource",
            get(protected_resource_metadata),
        )
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(protected_resource_metadata),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(authorization_server_metadata),
        )
        .route("/oauth/authorize", get(authorize))
        .route(
            "/oauth/token",
            post(token).layer(DefaultBodyLimit::max(MAX_TOKEN_BODY_BYTES)),
        )
        .layer(cors)
        .with_state(state)
}

fn not_found() -> Response {
    api_err(StatusCode::NOT_FOUND, "not_found", "Not found").into_response()
}

fn no_store(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    response
}

/// `GET /.well-known/oauth-protected-resource[/mcp]` (RFC 9728).
async fn protected_resource_metadata(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if !super::mcp_enabled(&state.db).await {
        return not_found();
    }
    let Some(issuer) = issuer(&state, &headers).await else {
        return not_found();
    };
    Json(json!({
        "resource": resource_for(&issuer),
        "authorization_servers": [issuer],
        "bearer_methods_supported": ["header"],
        // The least a chat client needs; it may ask for more and the person
        // decides on the consent page.
        "scopes_supported": ["read", "build"],
        "resource_name": "Oore",
        "resource_documentation": DOCS_URL,
    }))
    .into_response()
}

/// `GET /.well-known/oauth-authorization-server` (RFC 8414).
async fn authorization_server_metadata(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if !super::mcp_enabled(&state.db).await {
        return not_found();
    }
    let Some(issuer) = issuer(&state, &headers).await else {
        return not_found();
    };
    Json(json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}{AUTHORIZE_PATH}"),
        "token_endpoint": format!("{issuer}{TOKEN_PATH}"),
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": Ability::ALL.iter().map(|a| a.as_str()).collect::<Vec<_>>(),
        "client_id_metadata_document_supported": true,
        "authorization_response_iss_parameter_supported": true,
        "service_documentation": DOCS_URL,
    }))
    .into_response()
}

// ── Authorize ────────────────────────────────────────────────────

/// A page for the person when the request cannot go back to the client:
/// an unknown client or redirect URI must never be redirected to.
fn error_page(status: StatusCode, title: &str, message: &str) -> Response {
    let mut response = (
        status,
        Html(crate::integrations::error_page(title, message)),
    )
        .into_response();
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    no_store(response)
}

fn redirect(location: &str) -> Response {
    let mut response = StatusCode::FOUND.into_response();
    if let Ok(value) = HeaderValue::from_str(location) {
        response.headers_mut().insert(header::LOCATION, value);
    }
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    no_store(response)
}

/// Query parameters, refusing any that appear twice (OAuth 2.1 §3.1).
fn single_params(raw: Option<&str>) -> Result<HashMap<String, String>, String> {
    let mut params = HashMap::new();
    for (name, value) in url::form_urlencoded::parse(raw.unwrap_or_default().as_bytes()) {
        if params.insert(name.to_string(), value.to_string()).is_some() {
            return Err(name.to_string());
        }
    }
    Ok(params)
}

fn is_pkce_value(value: &str) -> bool {
    (43..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'))
}

/// `GET /oauth/authorize`
async fn authorize(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Response {
    if !super::mcp_enabled(&state.db).await {
        return not_found();
    }
    let source = crate::effective_client_ip(peer_addr, &headers);
    let now = now_unix();
    if !state.mcp_oauth.admit_authorize(source, now) {
        warn!(source_ip = %source, "MCP sign-in requests rate limited");
        return error_page(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many sign-in requests",
            "Wait a few minutes, then connect the app again.",
        );
    }
    let bad =
        |message: &str| error_page(StatusCode::BAD_REQUEST, "Cannot connect this app", message);

    let params = match single_params(query.as_deref()) {
        Ok(params) => params,
        Err(name) => return bad(&format!("The sign-in link repeats the {name} parameter.")),
    };
    let param = |name: &str| {
        params
            .get(name)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    };

    // Who the client is and where it wants the browser back. Until both
    // check out, nothing goes back to the client.
    let Some(client_id) = param("client_id") else {
        return bad("The sign-in link has no client ID.");
    };
    let Some(redirect_uri) = param("redirect_uri") else {
        return bad("The sign-in link has no redirect URI.");
    };
    let client = match client_metadata::resolve(&state.mcp_oauth.clients, client_id).await {
        Ok(client) => client,
        Err(reason) => {
            warn!(client_id = %client_id, reason = %reason.0, "MCP sign-in client refused");
            return bad(&reason.0);
        }
    };
    if !client.redirect_uris.iter().any(|uri| uri == redirect_uri) {
        warn!(client_id = %client_id, "MCP sign-in redirect URI not in the client's metadata");
        return bad(&format!(
            "{} asked to send you back to an address its metadata document does not list.",
            client.client_name
        ));
    }

    let Some(issuer) = issuer(&state, &headers).await else {
        return bad("This Oore instance has no address to sign in at.");
    };
    let client_state = param("state");
    let back = |error: &str, description: &str| {
        redirect(&with_params(
            redirect_uri,
            &[
                ("error", Some(error)),
                ("error_description", Some(description)),
                ("state", client_state),
                ("iss", Some(&issuer)),
            ],
        ))
    };

    if client_state.is_some_and(|s| s.chars().count() > MAX_STATE_CHARS) {
        return back("invalid_request", "state is too long");
    }
    if param("response_type") != Some("code") {
        return back(
            "unsupported_response_type",
            "Only response_type=code is supported",
        );
    }
    let Some(code_challenge) = param("code_challenge").filter(|c| is_pkce_value(c)) else {
        return back("invalid_request", "A PKCE code_challenge is required");
    };
    if param("code_challenge_method") != Some("S256") {
        return back("invalid_request", "code_challenge_method must be S256");
    }
    let expected = canonical_resource(&resource_for(&issuer)).unwrap_or_default();
    let resource = param("resource").and_then(canonical_resource);
    if resource.as_deref() != Some(expected.as_str()) {
        return back("invalid_target", &format!("resource must be {expected}"));
    }

    {
        let store = state.store.lock().await;
        match store.load().await {
            Ok(setup) if setup.setup_state == SetupState::Ready => {}
            Ok(_) => return back("temporarily_unavailable", "Oore setup is not complete"),
            Err(e) => {
                error!(error = %e, "failed to load setup state for MCP sign-in");
                return back("server_error", "Could not start sign-in");
            }
        }
    }

    // Abilities the client asked for: only preselects boxes.
    let requested: Vec<Ability> = param("scope")
        .unwrap_or_default()
        .split(' ')
        .filter_map(|scope| scope.parse().ok())
        .collect();

    let pool = &state.db;
    if let Err(e) = sqlx::query("DELETE FROM mcp_oauth_requests WHERE expires_at < ?1")
        .bind(now - KEEP_FINISHED_SECS)
        .execute(pool)
        .await
    {
        error!(error = %e, "failed to clean up MCP sign-in requests");
    }
    let pending: i64 = match sqlx::query_scalar(
        "SELECT COUNT(*) FROM mcp_oauth_requests WHERE status = 'pending' AND expires_at > ?1",
    )
    .bind(now)
    .fetch_one(pool)
    .await
    {
        Ok(count) => count,
        Err(e) => {
            error!(error = %e, "failed to count MCP sign-in requests");
            return back("server_error", "Could not start sign-in");
        }
    };
    if pending >= MAX_PENDING {
        return back(
            "temporarily_unavailable",
            "Too many sign-in requests are waiting. Try again later.",
        );
    }

    let request = generate_token();
    let id = Uuid::new_v4().to_string();
    let inserted = sqlx::query(
        "INSERT INTO mcp_oauth_requests \
           (id, request_hash, client_id, client_name, client_uri, logo_uri, redirect_uri, state, \
            code_challenge, resource, requested_abilities, requester_ip, created_at, expires_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
    )
    .bind(&id)
    .bind(hash_token(&request))
    .bind(&client.client_id)
    .bind(&client.client_name)
    .bind(&client.client_uri)
    .bind(&client.logo_uri)
    .bind(redirect_uri)
    .bind(client_state)
    .bind(code_challenge)
    .bind(&expected)
    .bind(encode_list(requested.iter().map(|a| a.as_str())))
    .bind(source.to_string())
    .bind(now)
    .bind(now + REQUEST_TTL_SECS)
    .execute(pool)
    .await;
    if let Err(e) = inserted {
        error!(error = %e, "failed to store MCP sign-in request");
        return back("server_error", "Could not start sign-in");
    }
    info!(source_ip = %source, client_id = %client.client_id, "MCP sign-in started");
    redirect(&consent_url(&state, &request).await)
}

// ── Token ────────────────────────────────────────────────────────

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    no_store(
        (
            status,
            Json(json!({"error": error, "error_description": description})),
        )
            .into_response(),
    )
}

fn invalid_grant(description: &str) -> Response {
    oauth_error(StatusCode::BAD_REQUEST, "invalid_grant", description)
}

/// Whether `verifier` is the PKCE verifier of `challenge` (S256), compared
/// in constant time.
fn pkce_matches(verifier: &str, challenge: &str) -> bool {
    if !is_pkce_value(verifier) {
        return false;
    }
    let computed = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(verifier.as_bytes()));
    constant_time_eq(computed.as_bytes(), challenge.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `POST /oauth/token`
async fn token(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !super::mcp_enabled(&state.db).await {
        return not_found();
    }
    let source = crate::effective_client_ip(peer_addr, &headers);
    let now = now_unix();
    if !state.mcp_oauth.admit_token(source, now) {
        warn!(source_ip = %source, "MCP token requests rate limited");
        return oauth_error(
            StatusCode::TOO_MANY_REQUESTS,
            "slow_down",
            "Too many token requests from this address. Wait a minute.",
        );
    }
    let form = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| {
            v.trim()
                .eq_ignore_ascii_case("application/x-www-form-urlencoded")
        });
    if !form {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Send the token request as application/x-www-form-urlencoded",
        );
    }
    let params = match single_params(std::str::from_utf8(&body).ok()) {
        Ok(params) => params,
        Err(name) => {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                &format!("{name} is repeated"),
            );
        }
    };
    let param = |name: &str| {
        params
            .get(name)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    };
    match param("grant_type") {
        Some("authorization_code") => {}
        Some(_) => {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "unsupported_grant_type",
                "Only authorization_code is supported. Sign in again when the token expires.",
            );
        }
        None => {
            return oauth_error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "grant_type is required",
            );
        }
    }
    let (Some(code), Some(client_id), Some(redirect_uri), Some(verifier)) = (
        param("code"),
        param("client_id"),
        param("redirect_uri"),
        param("code_verifier"),
    ) else {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "code, client_id, redirect_uri and code_verifier are required",
        );
    };

    let pool = &state.db;
    let row = match sqlx::query(
        "SELECT id, client_id, client_name, redirect_uri, code_challenge, resource, status, \
                decided_by, token_role, token_abilities, token_project_ids, token_expires_at, \
                token_approval_abilities, code_expires_at, api_token_id \
         FROM mcp_oauth_requests WHERE code_hash = ?1",
    )
    .bind(hash_token(code))
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return invalid_grant("The authorization code is not valid"),
        Err(e) => {
            error!(error = %e, "failed to load MCP authorization code");
            return oauth_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                "Try again",
            );
        }
    };
    let id: String = row.get("id");
    let client_name: String = row.get("client_name");

    // Claim the code before anything else, so it works at most once: a
    // second try, or two racing, finds it used.
    let mut tx = match pool.begin().await {
        Ok(tx) => tx,
        Err(e) => {
            error!(error = %e, "failed to start MCP token transaction");
            return oauth_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                "Try again",
            );
        }
    };
    let claimed = sqlx::query(
        "UPDATE mcp_oauth_requests SET status = 'consumed', consumed_at = ?1 \
         WHERE id = ?2 AND status = 'approved'",
    )
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await;
    match claimed {
        Ok(done) if done.rows_affected() == 1 => {}
        Ok(_) => {
            drop(tx);
            return code_reused(&state, &id, &client_name, source).await;
        }
        Err(e) => {
            error!(error = %e, "failed to claim MCP authorization code");
            return oauth_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                "Try again",
            );
        }
    }

    // The code is spent from here on, whether or not the checks pass.
    let failure = if row
        .get::<Option<i64>, _>("code_expires_at")
        .is_none_or(|at| at <= now)
    {
        Some((
            "invalid_grant",
            "The authorization code expired. Sign in again.",
        ))
    } else if row.get::<String, _>("client_id") != client_id {
        Some(("invalid_grant", "The code was issued to another client"))
    } else if row.get::<String, _>("redirect_uri") != redirect_uri {
        Some((
            "invalid_grant",
            "redirect_uri does not match the authorization request",
        ))
    } else if param("resource").is_some_and(|resource| {
        canonical_resource(resource).as_deref() != Some(row.get::<String, _>("resource").as_str())
    }) {
        Some((
            "invalid_target",
            "resource does not match the authorization request",
        ))
    } else if !pkce_matches(verifier, &row.get::<String, _>("code_challenge")) {
        Some((
            "invalid_grant",
            "code_verifier does not match the code challenge",
        ))
    } else {
        None
    };
    if let Some((error_code, description)) = failure {
        if let Err(e) = tx.commit().await {
            error!(error = %e, "failed to spend refused MCP authorization code");
        }
        warn!(request_id = %id, client_id = %client_id, reason = description, "MCP token request refused");
        return oauth_error(StatusCode::BAD_REQUEST, error_code, description);
    }

    let Some(approver) = row.get::<Option<String>, _>("decided_by") else {
        let _ = tx.commit().await;
        return invalid_grant("The person who approved this app is gone. Sign in again.");
    };
    let role: String = row
        .get::<Option<String>, _>("token_role")
        .unwrap_or_default();
    let expires_at: Option<i64> = row.get("token_expires_at");
    // An explicit list always: a missing or unreadable one grants only
    // reading, never what the role implies.
    let abilities = decode_abilities(row.get::<Option<String>, _>("token_abilities").as_deref())
        .filter(|list| !list.is_empty())
        .unwrap_or_else(|| vec![Ability::Read]);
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
    let name = format!("{client_name} (MCP)");
    let created =
        match create_api_token(&mut *tx, &approver, &name, &role, expires_at, &limits).await {
            Ok(created) => created,
            Err(e) => {
                error!(error = %e, "failed to create MCP API token");
                return oauth_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "server_error",
                    "Try again",
                );
            }
        };
    // The token is for this MCP server only: the API refuses it unless one
    // of the server's own tools makes the call.
    let scoped = sqlx::query("UPDATE api_tokens SET audience = 'mcp' WHERE id = ?1")
        .bind(&created.id)
        .execute(&mut *tx)
        .await;
    if let Err(e) = scoped {
        error!(error = %e, "failed to limit MCP API token to /mcp");
        return oauth_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "server_error",
            "Try again",
        );
    }
    let linked = sqlx::query("UPDATE mcp_oauth_requests SET api_token_id = ?1 WHERE id = ?2")
        .bind(&created.id)
        .bind(&id)
        .execute(&mut *tx)
        .await;
    if let Err(e) = linked {
        error!(error = %e, "failed to link MCP API token");
        return oauth_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "server_error",
            "Try again",
        );
    }
    if let Err(e) = tx.commit().await {
        error!(error = %e, "failed to commit MCP API token");
        return oauth_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "server_error",
            "Try again",
        );
    }

    let scope = abilities
        .iter()
        .map(|a| a.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let details = json!({
        "name": name,
        "role": role,
        "prefix": created.prefix,
        "abilities": scope,
        "client_name": client_name,
        "client_id": client_id,
        "via": "MCP sign-in",
    });
    if let Err(e) = write_audit_log(
        pool,
        Some(&approver),
        "api_token_created",
        "api_token",
        Some(&created.id),
        Some(&details.to_string()),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for MCP API token");
    }
    info!(user_id = %approver, token_id = %created.id, client_id = %client_id, "MCP sign-in token issued");

    let mut body = json!({
        "access_token": created.token,
        "token_type": "Bearer",
        "scope": scope,
    });
    if let Some(expires_at) = expires_at {
        body["expires_in"] = json!((expires_at - now).max(0));
    }
    no_store(Json(body).into_response())
}

/// A code used a second time: someone else may have it. Revoke the token
/// the first use made (OAuth 2.1 §4.1.3) and refuse.
async fn code_reused(state: &AppState, id: &str, client_name: &str, source: IpAddr) -> Response {
    let token_id: Option<String> =
        sqlx::query_scalar("SELECT api_token_id FROM mcp_oauth_requests WHERE id = ?1")
            .bind(id)
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .flatten();
    let now = now_unix();
    if let Some(token_id) = &token_id {
        match sqlx::query(
            "UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
        )
        .bind(now)
        .bind(token_id)
        .execute(&state.db)
        .await
        {
            Ok(done) if done.rows_affected() == 1 => {
                let details = json!({
                    "client_name": client_name,
                    "token_id": token_id,
                    "ip": source.to_string(),
                });
                if let Err(e) = write_audit_log(
                    &state.db,
                    None,
                    "mcp_oauth_code_reused",
                    "api_token",
                    Some(token_id),
                    Some(&details.to_string()),
                )
                .await
                {
                    error!(error = %e, "failed to write audit log for reused MCP code");
                }
            }
            Ok(_) => {}
            Err(e) => error!(error = %e, "failed to revoke token of a reused MCP code"),
        }
    }
    warn!(request_id = %id, source_ip = %source, "MCP authorization code used again; its token is revoked");
    invalid_grant("The authorization code was already used")
}

// ── Consent page endpoints (signed-in people) ────────────────────

async fn require_enabled(state: &AppState) -> Result<(), ApiFailure> {
    if super::mcp_enabled(&state.db).await {
        Ok(())
    } else {
        Err(api_err(StatusCode::NOT_FOUND, "not_found", "Not found"))
    }
}

/// Only a person in a browser session may connect a client: an API token
/// must not be able to mint more tokens through a side door.
async fn require_person(state: &AppState, auth: &AuthUser) -> Result<(), ApiFailure> {
    if auth.0.auth_source != AuthSource::Session || auth.0.token.is_some() {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "session_required",
            "Connect apps in the web app, signed in as yourself. API tokens cannot.",
        ));
    }
    rbac::check_permission(&state.enforcer, &auth.0.role, "api_tokens", "write").await
}

fn db_error(context: &'static str) -> impl FnOnce(sqlx::Error) -> ApiFailure {
    move |e| {
        error!(error = %e, "{context}");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "db_error",
            "Failed to load the connection request",
        )
    }
}

const SELECT_REQUEST: &str = "SELECT id, client_id, client_name, client_uri, logo_uri, \
     redirect_uri, state, resource, requested_abilities, requester_ip, created_at, expires_at, \
     status FROM mcp_oauth_requests WHERE request_hash = ?1";

async fn load(state: &AppState, request: &str) -> Result<SqliteRow, ApiFailure> {
    sqlx::query(SELECT_REQUEST)
        .bind(hash_token(request.trim()))
        .fetch_optional(&state.db)
        .await
        .map_err(db_error("failed to load MCP sign-in request"))?
        .ok_or_else(|| {
            api_err(
                StatusCode::NOT_FOUND,
                "not_found",
                "No app is waiting to connect with this link. Connect the app again.",
            )
        })
}

fn status_of(row: &SqliteRow, now: i64) -> McpOAuthRequestStatus {
    let status: String = row.get("status");
    let expires_at: i64 = row.get("expires_at");
    match status.as_str() {
        "denied" => McpOAuthRequestStatus::Denied,
        "consumed" => McpOAuthRequestStatus::Consumed,
        "approved" => McpOAuthRequestStatus::Approved,
        _ if expires_at <= now => McpOAuthRequestStatus::Expired,
        _ => McpOAuthRequestStatus::Pending,
    }
}

fn require_pending(row: &SqliteRow, now: i64) -> Result<(), ApiFailure> {
    let message = match status_of(row, now) {
        McpOAuthRequestStatus::Pending => return Ok(()),
        McpOAuthRequestStatus::Expired => "This request expired. Connect the app again.",
        McpOAuthRequestStatus::Denied => "This request was already denied.",
        McpOAuthRequestStatus::Approved | McpOAuthRequestStatus::Consumed => {
            "This request was already approved."
        }
    };
    Err(api_err(
        StatusCode::CONFLICT,
        "mcp_oauth_not_pending",
        message,
    ))
}

fn summary(row: &SqliteRow, approver_role: &str, now: i64) -> McpOAuthRequestSummary {
    let client_id: String = row.get("client_id");
    let redirect_uri: String = row.get("redirect_uri");
    let available = Ability::implied_by_role(approver_role);
    let requested = decode_abilities(
        row.get::<Option<String>, _>("requested_abilities")
            .as_deref(),
    )
    .unwrap_or_default()
    .into_iter()
    .filter(|a| available.contains(a))
    .collect();
    McpOAuthRequestSummary {
        client_host: host_of(&client_id),
        client_id,
        client_name: row.get("client_name"),
        client_uri: row.get("client_uri"),
        logo_uri: row.get("logo_uri"),
        redirect_host: host_of(&redirect_uri),
        redirect_is_local: Url::parse(&redirect_uri).is_ok_and(|url| is_loopback_url(&url)),
        redirect_uri,
        requested_abilities: requested,
        requester_ip: row.get("requester_ip"),
        created_at: row.get("created_at"),
        expires_at: row.get("expires_at"),
        status: status_of(row, now),
        role: approver_role.to_string(),
        available_abilities: available,
    }
}

/// `GET /v1/mcp/oauth/requests/{request}`
pub async fn get_request(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(request): Path<String>,
) -> Result<Json<McpOAuthRequestSummary>, ApiFailure> {
    require_enabled(&state).await?;
    require_person(&state, &auth).await?;
    let row = load(&state, &request).await?;
    Ok(Json(summary(&row, &auth.0.role, now_unix())))
}

/// `POST /v1/mcp/oauth/requests/{request}/approve`
pub async fn approve(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(request): Path<String>,
    body: Option<Json<ApproveMcpOAuthRequest>>,
) -> Result<Json<McpOAuthDecision>, ApiFailure> {
    require_enabled(&state).await?;
    require_person(&state, &auth).await?;
    let req = body.map(|Json(body)| body).unwrap_or_default();
    let now = now_unix();
    let row = load(&state, &request).await?;
    require_pending(&row, now)?;

    // Never more than the approver's own role holds.
    let grantable = Ability::implied_by_role(&auth.0.role);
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
    let code = generate_token();
    let updated = sqlx::query(
        "UPDATE mcp_oauth_requests SET status = 'approved', decided_by = ?1, decided_at = ?2, \
           token_role = ?3, token_abilities = ?4, token_project_ids = ?5, token_expires_at = ?6, \
           code_hash = ?7, code_expires_at = ?8, token_approval_abilities = ?10 \
         WHERE id = ?9 AND status = 'pending' AND expires_at > ?2",
    )
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&auth.0.role)
    .bind(encode_list(abilities.iter().map(|a| a.as_str())))
    .bind(encode_list(limits.project_ids.iter().map(String::as_str)))
    .bind(expires_at)
    .bind(hash_token(&code))
    .bind(now + CODE_TTL_SECS)
    .bind(&id)
    .bind(
        (!limits.approval_abilities.is_empty())
            .then(|| encode_list(limits.approval_abilities.iter().map(|a| a.as_str()))),
    )
    .execute(&state.db)
    .await
    .map_err(db_error("failed to approve MCP sign-in request"))?;
    if updated.rows_affected() != 1 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "mcp_oauth_not_pending",
            "This request was already approved, denied or expired.",
        ));
    }

    let client_id: String = row.get("client_id");
    let client_name: String = row.get("client_name");
    let redirect_uri: String = row.get("redirect_uri");
    let details = json!({
        "client_name": client_name,
        "client_id": client_id,
        "redirect_host": host_of(&redirect_uri),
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
        "mcp_oauth_approved",
        "auth",
        Some(&id),
        Some(&details.to_string()),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for MCP sign-in approval");
    }
    info!(user_id = %auth.0.user_id, request_id = %id, client_id = %client_id, "MCP sign-in approved");

    let resource: String = row.get("resource");
    let client_state: Option<String> = row.get("state");
    Ok(Json(McpOAuthDecision {
        status: McpOAuthRequestStatus::Approved,
        redirect_to: with_params(
            &redirect_uri,
            &[
                ("code", Some(&code)),
                ("state", client_state.as_deref()),
                ("iss", Some(issuer_of_resource(&resource))),
            ],
        ),
    }))
}

/// `POST /v1/mcp/oauth/requests/{request}/deny`
pub async fn deny(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(request): Path<String>,
) -> Result<Json<McpOAuthDecision>, ApiFailure> {
    require_enabled(&state).await?;
    require_person(&state, &auth).await?;
    let now = now_unix();
    let row = load(&state, &request).await?;
    require_pending(&row, now)?;
    let id: String = row.get("id");
    let updated = sqlx::query(
        "UPDATE mcp_oauth_requests SET status = 'denied', decided_by = ?1, decided_at = ?2 \
         WHERE id = ?3 AND status = 'pending'",
    )
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&id)
    .execute(&state.db)
    .await
    .map_err(db_error("failed to deny MCP sign-in request"))?;
    if updated.rows_affected() != 1 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "mcp_oauth_not_pending",
            "This request was already approved, denied or expired.",
        ));
    }
    let client_name: String = row.get("client_name");
    let client_id: String = row.get("client_id");
    let details = json!({
        "client_name": client_name,
        "client_id": client_id,
        "ip": row.get::<Option<String>, _>("requester_ip"),
    });
    if let Err(e) = write_audit_log(
        &state.db,
        Some(&auth.0.user_id),
        "mcp_oauth_denied",
        "auth",
        Some(&id),
        Some(&details.to_string()),
    )
    .await
    {
        error!(error = %e, "failed to write audit log for MCP sign-in denial");
    }
    info!(user_id = %auth.0.user_id, request_id = %id, client_id = %client_id, "MCP sign-in denied");

    let redirect_uri: String = row.get("redirect_uri");
    let resource: String = row.get("resource");
    let client_state: Option<String> = row.get("state");
    Ok(Json(McpOAuthDecision {
        status: McpOAuthRequestStatus::Denied,
        redirect_to: with_params(
            &redirect_uri,
            &[
                ("error", Some("access_denied")),
                ("error_description", Some("The person denied access")),
                ("state", client_state.as_deref()),
                ("iss", Some(issuer_of_resource(&resource))),
            ],
        ),
    }))
}

#[cfg(test)]
mod tests;
