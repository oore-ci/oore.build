#[cfg(test)]
mod agent_api_tests;
pub mod ai_explain;
pub mod api_tokens;
pub mod app_store_connect;
pub mod app_store_connect_keys;
pub mod app_store_publish;
pub mod apple_api;
pub mod approval_requests;
pub mod artifact_install;
pub mod artifact_sizes;
pub mod artifact_tokens;
pub mod artifacts;
pub mod audit_logs;
pub mod auth;
pub mod background;
pub mod build_analysis;
pub mod build_diagnosis;
pub mod build_failure_hint;
pub mod build_feedback;
pub mod build_insights;
pub mod build_trends;
pub mod builds;
pub mod commit_checks;
pub mod crypto;
pub mod device_login;
pub mod device_registration;
pub mod environments;
pub mod error_catalog;
pub mod events;
pub mod extractors;
pub mod frontend_pairing;
pub mod idempotency;
pub mod incidents;
pub mod instance_settings;
pub mod integrations;
pub mod key_check;
pub mod local_recovery;
pub mod logs;
pub mod mcp;
pub mod meta;
pub mod notification_channels;
pub mod notification_dispatch;
pub mod observability;
pub mod oidc;
pub mod operator;
pub mod personal;
pub mod pipeline_ios_signing;
pub mod pipeline_publish;
pub mod pipeline_schedules;
pub mod pipeline_signing;
pub mod pipelines;
pub mod project_members;
pub mod project_rbac;
pub mod projects;
pub mod queue_estimate;
pub mod rbac;
pub mod rehearsals;
pub mod release_freezes;
pub mod release_store;
pub mod releases;
pub mod repository_config_files;
pub mod repository_workflows;
pub mod retention;
#[cfg(test)]
mod route_spec_parity;
pub mod runners;
pub mod runtime_updates;
pub mod sample_app;
pub mod scheduler;
pub mod secrets;
pub mod session;
pub mod signing_adoption;
pub mod signing_expiry;
pub mod signing_identities;
pub mod step_retry;
pub mod storage;
pub mod store;
pub mod store_connections;
pub mod store_readiness;
pub mod store_sync;
pub mod store_vitals;
pub mod test_results;
pub mod testers;
pub mod token;
pub mod users;
pub mod util;
pub mod version_notes;
pub mod web_push;

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{ConnectInfo, DefaultBodyLimit, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware as axum_mw;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use metrics_exporter_prometheus::PrometheusHandle;
use oore_contract::{
    ApiError, BootstrapTokenVerifyRequest, BootstrapTokenVerifyResponse, HealthResponse,
    OidcConfigRecord, OidcConfigureRequest, OidcConfigureResponse, OidcSecretRecord, OwnerRecord,
    RemoteAuthMode, RuntimeMode, SetupCompleteResponse, SetupLocalOwnerCreateRequest,
    SetupLocalOwnerCreateResponse, SetupOidcStartRequest, SetupOidcStartResponse,
    SetupOidcVerifyRequest, SetupOidcVerifyResponse, SetupPreferencesRequest,
    SetupPreferencesResponse, SetupSessionRecord, SetupState, SetupStateFile, SetupStatus,
    SetupSummaryResponse, SetupTrustedProxyClaimOwnerResponse, SetupTrustedProxyConfigureRequest,
    SetupTrustedProxyConfigureResponse,
};
use serde_json::json;
use sqlx::{Row, SqlitePool};
use tokio::sync::{Mutex, RwLock};
use tower_http::cors::{AllowOrigin, CorsLayer};
use zeroize::Zeroizing;

use openidconnect::core::CoreProviderMetadata;
use openidconnect::{
    AuthenticationFlow, AuthorizationCode, ClientId, ClientSecret, CsrfToken, EndUserEmail,
    IssuerUrl, Nonce, PkceCodeChallenge, RedirectUrl, Scope, TokenResponse,
};
use tracing::{error, info, warn};

use crate::auth::{
    OidcConfig, PendingAuth, PendingAuthStore, SetupOidcAuthorization, build_http_client,
    oidc_config_from_state_file,
};
use crate::session::SessionStore;
use crate::store::{SetupStore, write_audit_log};
use crate::token::{generate_session_token, hash_token};
use crate::util::{api_err, extract_bearer, now_unix};

// ── Shared application state ─────────────────────────────────────

pub struct AppState {
    pub store: Mutex<SetupStore>,
    /// Shared runtime database pool. Setup state transitions remain serialized
    /// through `store`; ordinary queries use this clone directly.
    pub db: SqlitePool,
    pub sessions: SessionStore,
    pub pending_auth: Mutex<PendingAuthStore>,
    /// AES-256 encryption key used to encrypt secrets at rest.
    /// Wrapped in Zeroizing so the key is zeroed on drop.
    pub encryption_key: Zeroizing<Vec<u8>>,
    /// Casbin RBAC enforcer for permission checks.
    pub enforcer: rbac::CasbinEnforcer,
    /// Fixed-size failure budget for the active bootstrap token.
    pub bootstrap_failures: Mutex<BootstrapFailureBudget>,
    /// In-process job scheduler for runner dispatch.
    pub scheduler: Arc<scheduler::Scheduler>,
    /// Coalesced wake-up channel for the durable SQLite webhook queue.
    pub webhook_wake: tokio::sync::mpsc::Sender<()>,
    /// Runtime-configurable artifact storage backend.
    pub storage: Arc<RwLock<storage::StorageBackend>>,
    /// In-memory store for short-lived SSE streaming tokens.
    pub stream_tokens: logs::StreamTokenStore,
    /// Live build, runner and release events for `GET /v1/events`.
    pub events: Arc<events::EventHub>,
    /// Origins allowed for redirect URIs and CORS.
    pub allowed_origins: Arc<RwLock<Vec<String>>>,
    /// Effective public base URL for externally reachable callbacks/download links.
    pub public_url: Arc<RwLock<Option<String>>>,
    /// Owner-triggered backend update state.
    pub runtime_update: runtime_updates::RuntimeUpdateState,
    /// Short-lived, single-use local recovery capabilities minted over UDS.
    pub recovery_capabilities: local_recovery::RecoveryCapabilityStore,
    /// Outbound store client for release rollout changes and health.
    pub release_store: Arc<dyn releases::ReleaseStoreClient>,
    /// Rate limits on sign-in from another device.
    pub device_login: device_login::DeviceLoginLimiter,
    /// The finished API router, for running an approved call through every
    /// layer (`approval_requests`). Set once the router is built.
    pub api_router: std::sync::OnceLock<Router>,
    /// Rate limits and client metadata cache for MCP sign-in with OAuth.
    pub mcp_oauth: mcp::oauth::OAuthState,
}

// ── Constants ────────────────────────────────────────────────────

/// Convenience type alias
type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

const SETUP_SESSION_TTL_SECS: i64 = 30 * 60;

fn local_subject_for_email(email: &str) -> String {
    format!("local::{}", email.trim().to_lowercase())
}

fn trusted_proxy_subject_for_email(email: &str) -> String {
    format!("trusted-proxy::{}", email.trim().to_lowercase())
}

fn normalize_optional_setup_owner_email(
    value: Option<String>,
) -> Result<Option<String>, (StatusCode, Json<ApiError>)> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    crate::instance_settings::normalize_email_value(trimmed)
        .map(Some)
        .ok_or_else(|| {
            api_err(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "setup_owner_email must be a valid email address",
            )
        })
}

/// Maximum allowed failed bootstrap token attempts before lockout.
const MAX_BOOTSTRAP_FAILURES: u32 = 5;

#[derive(Default)]
pub struct BootstrapFailureBudget {
    active_token_hash: Option<String>,
    failures: u32,
}

impl BootstrapFailureBudget {
    fn record_failure(&mut self, active_token_hash: &str) -> u32 {
        if self.active_token_hash.as_deref() != Some(active_token_hash) {
            self.active_token_hash = Some(active_token_hash.to_string());
            self.failures = 0;
        }
        self.failures = self.failures.saturating_add(1);
        self.failures
    }

    fn clear(&mut self) {
        self.active_token_hash = None;
        self.failures = 0;
    }
}

// ── Helpers ──────────────────────────────────────────────────────

/// Validate a redirect_uri against the allowed origins list.
///
/// Rules:
/// 1. Must be a valid URL with no embedded credentials.
/// 2. Local-network callback hosts (localhost, .local, private/link-local IPs)
///    may use `http` or `https`.
/// 3. Public callback hosts must use `https` scheme.
/// 4. Path must be exactly `/auth/callback` (the single unified callback route).
/// 5. Public callback origins must appear in `allowed_origins`.
pub fn is_loopback_host(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }

    match host.parse::<IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => false,
    }
}

pub fn is_loopback_client(peer_addr: SocketAddr) -> bool {
    peer_addr.ip().is_loopback()
}

/// The loopback address that reaches a daemon listening on `listen`.
///
/// A daemon bound to a specific non-loopback address (for example a NetBird
/// interface) also binds this address, so the runner, CLI, and update
/// supervisor on the same host never depend on the private interface.
pub fn loopback_maintenance_addr(listen: SocketAddr) -> SocketAddr {
    let loopback = match listen.ip() {
        IpAddr::V4(_) => IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
        IpAddr::V6(_) => IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
    };
    SocketAddr::new(loopback, listen.port())
}

fn parse_ip_from_header(headers: &HeaderMap, name: &str) -> Option<IpAddr> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .and_then(|value| value.parse::<IpAddr>().ok())
}

fn parse_ip_token(raw: &str) -> Option<IpAddr> {
    let mut value = raw.trim();
    if value.is_empty() {
        return None;
    }

    // Header values may be quoted.
    value = value.trim_matches('"').trim();
    if value.is_empty() || value.eq_ignore_ascii_case("unknown") {
        return None;
    }

    // IPv6 with port (Forwarded spec, best-effort): for="[2001:db8::1]:1234"
    // or XFF variants like: [2001:db8::1]:1234
    if let Some(rest) = value.strip_prefix('[')
        && let Some(end) = rest.find(']')
    {
        return rest[..end].parse::<IpAddr>().ok();
    }

    // Raw IP.
    if let Ok(ip) = value.parse::<IpAddr>() {
        return Some(ip);
    }

    // IPv4 with port (best-effort)
    if value.contains('.')
        && let Some((ip_part, _port)) = value.rsplit_once(':')
        && let Ok(ip) = ip_part.parse::<IpAddr>()
    {
        return Some(ip);
    }

    None
}

fn parse_x_forwarded_for(headers: &HeaderMap) -> Option<IpAddr> {
    let raw = headers.get("x-forwarded-for")?.to_str().ok()?;
    // X-Forwarded-For: client, proxy1, proxy2. When a same-host proxy appends
    // to a client-provided header, the first element can be attacker-controlled.
    // For loopback-only enforcement, return a non-loopback IP if any is present.
    let mut first: Option<IpAddr> = None;
    for token in raw.split(',') {
        let Some(ip) = parse_ip_token(token) else {
            continue;
        };
        if first.is_none() {
            first = Some(ip);
        }
        if !ip.is_loopback() {
            return Some(ip);
        }
    }
    first
}

fn parse_forwarded_for(headers: &HeaderMap) -> Option<IpAddr> {
    let raw = headers.get("forwarded")?.to_str().ok()?;
    // RFC 7239: Forwarded: for=<client-ip>;proto=https;by=<proxy-ip>
    // Multiple values are comma-separated. The left-most entry can be
    // attacker-controlled if an upstream proxy appends to an existing header.
    let mut first: Option<IpAddr> = None;
    for entry in raw.split(',') {
        for part in entry.split(';') {
            let part = part.trim();
            let Some(rest) = part.strip_prefix("for=") else {
                continue;
            };
            let Some(ip) = parse_ip_token(rest) else {
                continue;
            };
            if first.is_none() {
                first = Some(ip);
            }
            if !ip.is_loopback() {
                return Some(ip);
            }
        }
    }
    first
}

/// Determine the effective client IP address for a request.
///
/// For loopback peers, this optionally consults common forwarded headers that
/// same-host proxies (ex: cloudflared) set. This prevents loopback-only
/// endpoints from being reachable over a public reverse proxy that connects to
/// the daemon via 127.0.0.1.
///
/// Security: we only trust forwarded headers when the immediate peer is
/// loopback, because forwarded headers are otherwise trivially spoofable by
/// remote clients.
pub fn effective_client_ip(peer_addr: SocketAddr, headers: &HeaderMap) -> IpAddr {
    let peer_ip = peer_addr.ip();
    if !peer_ip.is_loopback() {
        return peer_ip;
    }

    // Collect candidates from trusted-by-loopback forwarded headers.
    let mut candidates = Vec::new();

    // Cloudflare: the true client IP (when set by a same-host tunnel/proxy).
    if let Some(ip) = parse_ip_from_header(headers, "cf-connecting-ip") {
        candidates.push(ip);
    }

    // RFC 7239
    if let Some(ip) = parse_forwarded_for(headers) {
        candidates.push(ip);
    }

    // De-facto standard
    if let Some(ip) = parse_x_forwarded_for(headers) {
        candidates.push(ip);
    }

    // Common nginx header
    if let Some(ip) = parse_ip_from_header(headers, "x-real-ip") {
        candidates.push(ip);
    }

    // Prefer any non-loopback claim to prevent spoofed loopback prefixes from
    // bypassing loopback-only endpoints when a proxy appends the real client IP.
    if let Some(ip) = candidates.iter().copied().find(|ip| !ip.is_loopback()) {
        return ip;
    }

    candidates.first().copied().unwrap_or(peer_ip)
}

fn is_local_network_host(host: &str) -> bool {
    if is_loopback_host(host) {
        return true;
    }

    let host_lower = host.to_ascii_lowercase();
    if host_lower.ends_with(".local") {
        return true;
    }

    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_private() || ip.is_link_local(),
        Ok(IpAddr::V6(ip)) => ip.is_unique_local() || ip.is_unicast_link_local(),
        Err(_) => false,
    }
}

pub fn validate_redirect_uri(
    uri: &str,
    allowed_origins: &[String],
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let parsed = url::Url::parse(uri).map_err(|_| {
        api_err(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "redirect_uri is not a valid URL",
        )
    })?;

    // Reject URLs with embedded credentials
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "redirect_uri must not contain credentials",
        ));
    }

    // Validate path
    if parsed.path() != "/auth/callback" {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "redirect_uri path must be /auth/callback",
        ));
    }

    let host = parsed.host_str().unwrap_or("");
    if is_local_network_host(host) {
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "invalid_redirect_uri",
                "local-network redirect_uri must use http or https scheme",
            ));
        }
        return Ok(());
    }

    // Public host: require https
    if parsed.scheme() != "https" {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "public redirect_uri must use https scheme",
        ));
    }

    // Public callback origins must be explicitly allowlisted.
    let origin = parsed.origin().ascii_serialization();
    if !allowed_origins.iter().any(|o| o == &origin) {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "redirect_uri origin is not in the allowed origins list",
        ));
    }

    Ok(())
}

/// Validate the setup session token against the current state file.
///
/// On success, bumps the session expiry (sliding window) so that each
/// successful request resets the 30-minute TTL.
///
/// Returns `Ok(())` if the session is valid, or an appropriate HTTP error.
fn validate_session(
    state_file: &mut SetupStateFile,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let token = extract_bearer(headers).ok_or_else(|| {
        api_err(
            StatusCode::UNAUTHORIZED,
            "missing_auth",
            "Authorization header required",
        )
    })?;

    validate_session_hash(state_file, &hash_token(token))
}

fn validate_session_hash(
    state_file: &mut SetupStateFile,
    expected_hash: &str,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let session = state_file.setup_session.as_ref().ok_or_else(|| {
        api_err(
            StatusCode::UNAUTHORIZED,
            "no_session",
            "No active setup session",
        )
    })?;

    if expected_hash != session.hash {
        return Err(api_err(
            StatusCode::UNAUTHORIZED,
            "invalid_session",
            "Invalid session token",
        ));
    }

    if now_unix() > session.expires_at {
        return Err(api_err(
            StatusCode::UNAUTHORIZED,
            "session_expired",
            "Setup session has expired",
        ));
    }

    // Sliding window: bump session expiry on each successful validation
    if let Some(ref mut session) = state_file.setup_session {
        session.expires_at = now_unix() + SETUP_SESSION_TTL_SECS;
    }

    Ok(())
}

fn stale_setup_oidc_error() -> (StatusCode, Json<ApiError>) {
    api_err(
        StatusCode::CONFLICT,
        "stale_oidc_setup",
        "Setup or OIDC settings changed after sign-in started. Start sign-in again.",
    )
}

fn validate_setup_oidc_authorization(
    state_file: &mut SetupStateFile,
    authorization: &SetupOidcAuthorization,
    generation: &str,
    runtime_mode: RuntimeMode,
    remote_auth_mode: RemoteAuthMode,
    redirect_uri: &str,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    if state_file.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    if state_file.setup_state != SetupState::IdpConfigured || state_file.owner.is_some() {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            format!(
                "Owner OIDC requires idp_configured state without an owner, current: {}",
                state_file.setup_state
            ),
        ));
    }

    validate_session_hash(state_file, &authorization.session_hash)?;

    if !authorization.matches(
        state_file,
        generation,
        runtime_mode,
        remote_auth_mode,
        redirect_uri,
    ) {
        return Err(stale_setup_oidc_error());
    }

    Ok(())
}

async fn load_setup_oidc_modes(
    state: &AppState,
) -> Result<(RuntimeMode, RemoteAuthMode), (StatusCode, Json<ApiError>)> {
    let runtime_mode = crate::instance_settings::load_runtime_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load runtime mode for setup OIDC");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine runtime mode",
            )
        })?;
    let remote_auth_mode = crate::instance_settings::load_remote_auth_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load remote auth mode for setup OIDC");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine remote auth mode",
            )
        })?;

    Ok((runtime_mode, remote_auth_mode))
}

async fn commit_setup_oidc_pending(
    state: &Arc<AppState>,
    state_value: String,
    pending_auth: PendingAuth,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let authorization = pending_auth.setup.as_ref().ok_or_else(|| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "invalid_setup_authorization",
            "Failed to bind the OIDC request to setup",
        )
    })?;

    let allowed_origins = state.allowed_origins.read().await.clone();
    validate_redirect_uri(&pending_auth.redirect_uri, &allowed_origins)?;

    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to reload setup state before saving OIDC request");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;
    let (runtime_mode, remote_auth_mode) = load_setup_oidc_modes(state).await?;
    let generation = state
        .pending_auth
        .lock()
        .await
        .setup_generation()
        .to_string();
    validate_setup_oidc_authorization(
        &mut sf,
        authorization,
        &generation,
        runtime_mode,
        remote_auth_mode,
        &pending_auth.redirect_uri,
    )?;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup session before OIDC redirect");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    let now = pending_auth.created_at;
    state
        .pending_auth
        .lock()
        .await
        .insert_setup(state_value, pending_auth, now)
        .map_err(|_| {
            api_err(
                StatusCode::TOO_MANY_REQUESTS,
                "too_many_pending",
                "Too many pending authentication requests",
            )
        })
}

async fn validate_setup_oidc_callback(
    state: &Arc<AppState>,
    authorization: &SetupOidcAuthorization,
    redirect_uri: &str,
) -> Result<OidcConfig, (StatusCode, Json<ApiError>)> {
    let allowed_origins = state.allowed_origins.read().await.clone();
    validate_redirect_uri(redirect_uri, &allowed_origins)?;

    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state during OIDC callback");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;
    let (runtime_mode, remote_auth_mode) = load_setup_oidc_modes(state).await?;
    let generation = state
        .pending_auth
        .lock()
        .await
        .setup_generation()
        .to_string();
    validate_setup_oidc_authorization(
        &mut sf,
        authorization,
        &generation,
        runtime_mode,
        remote_auth_mode,
        redirect_uri,
    )?;
    let oidc_config = oidc_config_from_state_file(&sf, &state.encryption_key)?;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup session during OIDC callback");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    Ok(oidc_config)
}

async fn commit_setup_oidc_owner(
    state: &Arc<AppState>,
    authorization: &SetupOidcAuthorization,
    redirect_uri: &str,
    email: &str,
    subject: &str,
) -> Result<Option<i64>, (StatusCode, Json<ApiError>)> {
    let allowed_origins = state.allowed_origins.read().await.clone();
    validate_redirect_uri(redirect_uri, &allowed_origins)?;

    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to reload setup state before owner creation");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;
    let (runtime_mode, remote_auth_mode) = load_setup_oidc_modes(state).await?;
    let generation = state
        .pending_auth
        .lock()
        .await
        .setup_generation()
        .to_string();
    validate_setup_oidc_authorization(
        &mut sf,
        authorization,
        &generation,
        runtime_mode,
        remote_auth_mode,
        redirect_uri,
    )?;

    let now = now_unix();
    sf.owner = Some(OwnerRecord {
        email: email.to_string(),
        oidc_subject: Some(subject.to_string()),
        created_at: now,
    });
    sf.setup_state = SetupState::OwnerCreated;
    sf.updated_at = now;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup owner");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;
    state.pending_auth.lock().await.invalidate_setup();

    Ok(sf.setup_session.as_ref().map(|session| session.expires_at))
}

// ── Handlers ─────────────────────────────────────────────────────

pub(crate) fn installed_runtime_metadata() -> HealthResponse {
    let install_root = std::env::var_os("OORE_INSTALL_ROOT")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".oore")));

    let read_trimmed = |name: &str| -> Option<String> {
        let root = install_root.as_ref()?;
        let value = std::fs::read_to_string(root.join(name)).ok()?;
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    };

    HealthResponse {
        version: read_trimmed("VERSION").unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string()),
        channel: read_trimmed("CHANNEL"),
        github_repo: read_trimmed("GITHUB_REPO"),
        package_version: env!("CARGO_PKG_VERSION").to_string(),
        ok: true,
    }
}

async fn healthz() -> Json<HealthResponse> {
    Json(installed_runtime_metadata())
}

/// Liveness is intentionally independent of SQLite so a process which can
/// accept requests remains observable while a dependency is being repaired.
async fn readyz(State(state): State<Arc<AppState>>) -> (StatusCode, Json<serde_json::Value>) {
    let db_ready = sqlx::query("SELECT 1").execute(&state.db).await.is_ok();
    let encryption_ready = state.encryption_key.len() == 32
        && db_ready
        && key_check::key_matches_database(&state.db, &state.encryption_key)
            .await
            .unwrap_or(false);
    let ready = db_ready && encryption_ready;
    let runtime = installed_runtime_metadata();
    (
        if ready {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        },
        Json(json!({
            "ok": ready,
            "database": db_ready,
            // Migrations and the runtime key are completed before the router is built.
            "migrations": db_ready,
            "encryption": encryption_ready,
            // The running binary's version, so update clients can tell a restarted
            // daemon from the old process still serving after VERSION changed.
            "version": runtime.version,
            "package_version": runtime.package_version,
        })),
    )
}

async fn setup_status(State(state): State<Arc<AppState>>) -> ApiResult<SetupStatus> {
    let sf = {
        let store = state.store.lock().await;
        store.load().await.map_err(|e| {
            error!(error = %e, "failed to load setup state");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to load setup state",
            )
        })?
    };

    let runtime_mode = crate::instance_settings::load_runtime_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load runtime mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to load runtime mode",
            )
        })?;
    let remote_auth_mode = crate::instance_settings::load_remote_auth_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load remote auth mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to load remote auth mode",
            )
        })?;

    Ok(Json(SetupStatus::from_state(
        sf.instance_id,
        sf.setup_state,
        runtime_mode,
        remote_auth_mode,
    )))
}

async fn verify_bootstrap_token(
    State(state): State<Arc<AppState>>,
    Json(req): Json<BootstrapTokenVerifyRequest>,
) -> ApiResult<BootstrapTokenVerifyResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    // Setup must not be complete — all setup endpoints are disabled after ready
    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    // Bootstrap token record must exist
    let bt = sf.bootstrap_token.as_ref().ok_or_else(|| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "no_bootstrap_token",
            "No bootstrap token has been generated",
        )
    })?;

    // Must not already be consumed
    if bt.consumed_at.is_some() {
        return Err(api_err(
            StatusCode::GONE,
            "token_consumed",
            "Bootstrap token has already been consumed",
        ));
    }

    // Must not be expired
    if now_unix() > bt.expires_at {
        return Err(api_err(
            StatusCode::GONE,
            "token_expired",
            "Bootstrap token has expired",
        ));
    }

    // Hash must match
    let request_hash = hash_token(&req.token);
    if request_hash != bt.hash {
        let mut failures = state.bootstrap_failures.lock().await;
        let attempts = failures.record_failure(&bt.hash);
        warn!(attempts, "invalid bootstrap token attempt");
        if attempts > MAX_BOOTSTRAP_FAILURES {
            return Err(api_err(
                StatusCode::TOO_MANY_REQUESTS,
                "too_many_attempts",
                "Too many failed verification attempts. Generate a new bootstrap token.",
            ));
        }
        return Err(api_err(
            StatusCode::UNAUTHORIZED,
            "invalid_token",
            "Bootstrap token is invalid",
        ));
    }

    state.bootstrap_failures.lock().await.clear();

    // Mark token as consumed
    let now = now_unix();
    if let Some(ref mut bt_mut) = sf.bootstrap_token {
        bt_mut.consumed_at = Some(now);
    }

    // Generate session token and store its hash with sliding TTL
    let session_token = generate_session_token();
    let session_expires_at = now + SETUP_SESSION_TTL_SECS;
    sf.setup_session = Some(SetupSessionRecord {
        hash: hash_token(&session_token),
        expires_at: session_expires_at,
    });

    sf.updated_at = now;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    Ok(Json(BootstrapTokenVerifyResponse {
        session_token,
        expires_at: session_expires_at,
    }))
}

async fn configure_oidc(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<OidcConfigureRequest>,
) -> ApiResult<OidcConfigureResponse> {
    // M7: Validate input
    if req.issuer_url.is_empty() || req.issuer_url.len() > 2048 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "issuer_url must be between 1 and 2048 characters",
        ));
    }

    if url::Url::parse(&req.issuer_url).is_err() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "issuer_url is not a valid URL",
        ));
    }

    if req.client_id.is_empty() || req.client_id.len() > 256 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "client_id must be between 1 and 256 characters",
        ));
    }

    if let Some(ref secret) = req.client_secret
        && (secret.is_empty() || secret.len() > 1024)
    {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "client_secret must be between 1 and 1024 characters",
        ));
    }

    if req.client_secret.is_some() && req.clear_client_secret {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "client_secret and clear_client_secret cannot be used together",
        ));
    }

    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    // State gates first — deterministic 409 regardless of session state
    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    if !matches!(
        sf.setup_state,
        SetupState::BootstrapPending | SetupState::IdpConfigured
    ) {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            format!(
                "OIDC can only be configured in bootstrap_pending or idp_configured state, current: {}",
                sf.setup_state
            ),
        ));
    }

    validate_session(&mut sf, &headers)?;
    drop(store);

    let now = now_unix();

    let discovered = oidc::discover_provider(&req.issuer_url)
        .await
        .map_err(|e| {
            error!(error = %e, "OIDC discovery failed");
            api_err(
                StatusCode::BAD_REQUEST,
                "oidc_discovery_failed",
                "Failed to discover OIDC provider",
            )
        })?;
    let (issuer, authorization_endpoint, token_endpoint, userinfo_endpoint, jwks_uri) = (
        discovered.issuer,
        discovered.authorization_endpoint,
        discovered.token_endpoint,
        discovered.userinfo_endpoint,
        discovered.jwks_uri,
    );

    // Discovery is network-bound. Re-read and revalidate after it completes so
    // concurrent setup transitions cannot be overwritten by this request.
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to reload setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;
    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }
    let is_reconfigure = sf.setup_state == SetupState::IdpConfigured;
    if sf.setup_state != SetupState::BootstrapPending && !is_reconfigure {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            format!(
                "OIDC can only be configured in bootstrap_pending or idp_configured state, current: {}",
                sf.setup_state
            ),
        ));
    }
    validate_session(&mut sf, &headers)?;

    let credential_identity_changed = sf
        .oidc_config
        .as_ref()
        .is_some_and(|current| current.issuer_url != issuer || current.client_id != req.client_id);
    if credential_identity_changed
        && req.client_secret.is_none()
        && !req.clear_client_secret
        && sf.oidc_secret.is_some()
    {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "oidc_secret_reentry_required",
            "Re-enter the OIDC client secret or explicitly remove it when changing issuer or client ID",
        ));
    }

    if req.clear_client_secret {
        sf.oidc_secret = None;
    } else if let Some(secret) = req.client_secret {
        // C2: secret will be dropped (and zeroized if using Zeroizing wrapper)
        // at end of scope naturally. The encryption key is already Zeroizing.
        let encrypted = crypto::encrypt(&secret, &state.encryption_key).map_err(|e| {
            error!(error = %e, "failed to encrypt client secret");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "encryption_error",
                "Failed to encrypt client secret",
            )
        })?;
        sf.oidc_secret = Some(OidcSecretRecord {
            encrypted_client_secret: encrypted,
            stored_at: now,
        });
    } else if sf.oidc_config.is_none() {
        sf.oidc_secret = None;
    }

    let has_client_secret = sf.oidc_secret.is_some();
    sf.oidc_config = Some(OidcConfigRecord {
        issuer_url: issuer.clone(),
        client_id: req.client_id,
        has_client_secret,
        authorization_endpoint,
        token_endpoint,
        userinfo_endpoint,
        jwks_uri,
        configured_at: now,
    });

    sf.setup_state = SetupState::IdpConfigured;
    sf.updated_at = now;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;
    state.pending_auth.lock().await.invalidate_setup();
    if is_reconfigure {
        info!("cleared pending OIDC auth requests after OIDC reconfiguration");
    }
    drop(store);

    Ok(Json(OidcConfigureResponse {
        state: SetupState::IdpConfigured,
        discovered_issuer: issuer,
        session_expires_at: sf.setup_session.as_ref().map(|s| s.expires_at),
    }))
}

/// `POST /v1/setup/preferences`
///
/// Persists setup-time runtime/auth mode preferences while setup is still in
/// progress. This endpoint is bootstrap-session gated.
async fn setup_preferences(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SetupPreferencesRequest>,
) -> ApiResult<SetupPreferencesResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    if sf.setup_state == SetupState::OwnerCreated {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            "Setup preferences cannot be changed after owner creation",
        ));
    }

    validate_session(&mut sf, &headers)?;

    let runtime_mode = req.runtime_mode;
    let remote_auth_mode = if runtime_mode == RuntimeMode::Local {
        RemoteAuthMode::Oidc
    } else {
        req.remote_auth_mode.unwrap_or(RemoteAuthMode::Oidc)
    };
    let now = now_unix();
    let mut transaction = state.db.begin_with("BEGIN IMMEDIATE").await.map_err(|e| {
        error!(error = %e, "failed to begin setup preference transaction");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup preferences",
        )
    })?;
    let previous =
        sqlx::query("SELECT runtime_mode, remote_auth_mode FROM instance_preferences WHERE id = 1")
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to load setup preferences");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to determine the current access method",
                )
            })?;
    let previous_runtime_mode = previous
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("runtime_mode").ok())
        .and_then(|value| value.parse::<RuntimeMode>().ok())
        .unwrap_or(RuntimeMode::Local);
    let previous_remote_auth_mode = previous
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("remote_auth_mode").ok())
        .and_then(|value| value.parse::<RemoteAuthMode>().ok())
        .unwrap_or(RemoteAuthMode::Oidc);
    let leaves_unfinished_oidc = sf.setup_state == SetupState::IdpConfigured
        && (sf.oidc_config.is_some() || sf.oidc_secret.is_some())
        && (runtime_mode != RuntimeMode::Remote || remote_auth_mode != RemoteAuthMode::Oidc);

    sqlx::query(
        "INSERT INTO instance_preferences (id, key_storage_mode, runtime_mode, remote_auth_mode, updated_by, created_at, updated_at)
         VALUES (1, 'file', ?1, ?2, NULL, ?3, ?3)
         ON CONFLICT(id) DO UPDATE SET
            key_storage_mode = excluded.key_storage_mode,
            runtime_mode = excluded.runtime_mode,
            remote_auth_mode = excluded.remote_auth_mode,
            updated_at = excluded.updated_at",
    )
    .bind(runtime_mode.to_string())
    .bind(remote_auth_mode.to_string())
    .bind(now)
    .execute(&mut *transaction)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to persist setup preferences");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup preferences",
        )
    })?;

    sf.updated_at = now;
    if leaves_unfinished_oidc {
        sf.oidc_config = None;
        sf.oidc_secret = None;
        sqlx::query(
            "UPDATE setup_state SET
                session_hash = ?1,
                session_expires_at = ?2,
                oidc_issuer_url = NULL,
                oidc_client_id = NULL,
                oidc_has_client_secret = NULL,
                oidc_authorization_endpoint = NULL,
                oidc_token_endpoint = NULL,
                oidc_userinfo_endpoint = NULL,
                oidc_jwks_uri = NULL,
                oidc_configured_at = NULL,
                oidc_encrypted_client_secret = NULL,
                oidc_secret_stored_at = NULL,
                updated_at = ?3
             WHERE id = 1",
        )
        .bind(sf.setup_session.as_ref().map(|session| &session.hash))
        .bind(sf.setup_session.as_ref().map(|session| session.expires_at))
        .bind(now)
        .execute(&mut *transaction)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to clear unfinished OIDC settings");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to replace the unfinished access method",
            )
        })?;
    } else {
        sqlx::query(
            "UPDATE setup_state SET session_hash = ?1, session_expires_at = ?2, updated_at = ?3 WHERE id = 1",
        )
        .bind(sf.setup_session.as_ref().map(|session| &session.hash))
        .bind(sf.setup_session.as_ref().map(|session| session.expires_at))
        .bind(now)
        .execute(&mut *transaction)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to save setup session");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to save setup preferences",
            )
        })?;
    }
    transaction.commit().await.map_err(|e| {
        error!(error = %e, "failed to commit setup preferences");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup preferences",
        )
    })?;
    if leaves_unfinished_oidc
        || previous_runtime_mode != runtime_mode
        || previous_remote_auth_mode != remote_auth_mode
    {
        state.pending_auth.lock().await.invalidate_setup();
    }

    Ok(Json(SetupPreferencesResponse {
        runtime_mode,
        remote_auth_mode,
        session_expires_at: sf.setup_session.as_ref().map(|s| s.expires_at),
    }))
}

/// `POST /v1/setup/trusted-proxy/configure`
///
/// Configures trusted proxy runtime auth during setup and marks auth as
/// configured (`setup_state = IdpConfigured`).
async fn setup_trusted_proxy_configure(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SetupTrustedProxyConfigureRequest>,
) -> ApiResult<SetupTrustedProxyConfigureResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    if sf.setup_state == SetupState::OwnerCreated {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            "Trusted proxy settings cannot be changed after owner creation",
        ));
    }

    validate_session(&mut sf, &headers)?;

    let runtime_mode = crate::instance_settings::load_runtime_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load runtime mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine runtime mode",
            )
        })?;
    let remote_auth_mode = crate::instance_settings::load_remote_auth_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load remote auth mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine remote auth mode",
            )
        })?;
    if runtime_mode != RuntimeMode::Remote || remote_auth_mode != RemoteAuthMode::TrustedProxy {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "mode_restricted",
            "Trusted proxy setup requires remote runtime with trusted_proxy auth mode",
        ));
    }

    let user_email_header = req
        .user_email_header
        .as_deref()
        .and_then(crate::instance_settings::normalize_header_name)
        .unwrap_or_else(|| {
            crate::instance_settings::DEFAULT_TRUSTED_PROXY_EMAIL_HEADER.to_string()
        });
    let setup_owner_email = normalize_optional_setup_owner_email(req.setup_owner_email)?;
    let trusted_proxy_cidrs =
        crate::instance_settings::normalize_requested_trusted_proxy_cidrs(req.trusted_proxy_cidrs)?;
    let trusted_proxy_cidrs_json = serde_json::to_string(&trusted_proxy_cidrs).map_err(|e| {
        error!(error = %e, "failed to serialize trusted proxy cidrs");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save trusted proxy settings",
        )
    })?;

    let encrypted_shared_secret = if let Some(secret) = req.shared_secret {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            None
        } else {
            if trimmed.len() > 1024 {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "shared_secret must be 1024 characters or fewer",
                ));
            }
            Some(
                crypto::encrypt(trimmed, &state.encryption_key).map_err(|e| {
                    error!(error = %e, "failed to encrypt trusted proxy shared secret");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "encryption_error",
                        "Failed to save trusted proxy shared secret",
                    )
                })?,
            )
        }
    } else {
        None
    };

    let now = now_unix();
    sqlx::query(
        "INSERT INTO trusted_proxy_settings (id, user_email_header, setup_owner_email, trusted_proxy_cidrs_json, encrypted_shared_secret, updated_by, created_at, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, NULL, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET
            user_email_header = excluded.user_email_header,
            setup_owner_email = excluded.setup_owner_email,
            trusted_proxy_cidrs_json = excluded.trusted_proxy_cidrs_json,
            encrypted_shared_secret = excluded.encrypted_shared_secret,
            updated_at = excluded.updated_at",
    )
    .bind(&user_email_header)
    .bind(&setup_owner_email)
    .bind(&trusted_proxy_cidrs_json)
    .bind(encrypted_shared_secret.clone())
    .bind(now)
    .execute(&state.db)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to persist trusted proxy setup settings");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save trusted proxy settings",
        )
    })?;

    sf.setup_state = SetupState::IdpConfigured;
    sf.updated_at = now;
    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;
    state.pending_auth.lock().await.invalidate_setup();

    Ok(Json(SetupTrustedProxyConfigureResponse {
        state: sf.setup_state,
        setup_owner_email,
        has_shared_secret: encrypted_shared_secret.is_some(),
        configured_at: now,
        session_expires_at: sf.setup_session.as_ref().map(|s| s.expires_at),
    }))
}

/// `POST /v1/setup/owner/claim-trusted-proxy`
///
/// Creates the owner from trusted proxy identity headers.
async fn setup_owner_claim_trusted_proxy(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> ApiResult<SetupTrustedProxyClaimOwnerResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    if sf.setup_state != SetupState::IdpConfigured {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            format!(
                "Trusted proxy owner claim requires idp_configured state, current: {}",
                sf.setup_state
            ),
        ));
    }

    validate_session(&mut sf, &headers)?;

    let runtime_mode = crate::instance_settings::load_runtime_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load runtime mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine runtime mode",
            )
        })?;
    let remote_auth_mode = crate::instance_settings::load_remote_auth_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load remote auth mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine remote auth mode",
            )
        })?;
    if runtime_mode != RuntimeMode::Remote || remote_auth_mode != RemoteAuthMode::TrustedProxy {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "mode_restricted",
            "Trusted proxy owner claim is only available in remote trusted proxy mode",
        ));
    }

    let trusted_proxy_settings =
        crate::instance_settings::load_effective_trusted_proxy_settings(&state.db)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to load trusted proxy settings");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to load trusted proxy settings",
                )
            })?;
    if !trusted_proxy_settings.configured {
        return Err(api_err(
            StatusCode::CONFLICT,
            "trusted_proxy_not_configured",
            "Configure trusted proxy settings before claiming owner identity",
        ));
    }
    if !crate::instance_settings::is_trusted_proxy_peer(peer_addr.ip(), &trusted_proxy_settings) {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "trusted_proxy_peer_not_allowed",
            "Trusted proxy owner claim must come from an allowlisted proxy peer",
        ));
    }
    crate::instance_settings::verify_trusted_proxy_shared_secret(
        &headers,
        &trusted_proxy_settings,
        &state.encryption_key,
    )?;
    let email =
        crate::instance_settings::extract_trusted_proxy_email(&headers, &trusted_proxy_settings)?;
    if let Some(expected_owner_email) = trusted_proxy_settings.setup_owner_email.as_deref()
        && email != expected_owner_email
    {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "trusted_proxy_owner_email_mismatch",
            "Trusted proxy identity does not match the configured setup owner email",
        ));
    }

    let now = now_unix();
    sf.owner = Some(OwnerRecord {
        email: email.clone(),
        oidc_subject: Some(trusted_proxy_subject_for_email(&email)),
        created_at: now,
    });
    sf.setup_state = SetupState::OwnerCreated;
    sf.updated_at = now;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    Ok(Json(SetupTrustedProxyClaimOwnerResponse {
        state: sf.setup_state,
        owner_email: email,
        session_expires_at: sf.setup_session.as_ref().map(|s| s.expires_at),
    }))
}

/// `POST /v1/setup/owner/start-oidc`
///
/// Initiates an OIDC authorization code flow during setup. Requires a valid
/// setup session and `setup_state == IdpConfigured`.
///
/// The frontend provides a `redirect_uri` (its own callback URL) and gets
/// back an `authorization_url` + CSRF `state` to redirect the user to.
async fn setup_oidc_start(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SetupOidcStartRequest>,
) -> ApiResult<SetupOidcStartResponse> {
    // H5: Validate redirect_uri
    let allowed_origins = state.allowed_origins.read().await.clone();
    validate_redirect_uri(&req.redirect_uri, &allowed_origins)?;

    // Bind the authorization request to one exact setup generation and OIDC
    // configuration before any network work begins.
    let (setup_authorization, oidc_config) = {
        let store = state.store.lock().await;
        let mut sf = store.load().await.map_err(|e| {
            error!(error = %e, "failed to load setup state");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to load setup state",
            )
        })?;

        if sf.setup_state == SetupState::Ready {
            return Err(api_err(
                StatusCode::CONFLICT,
                "already_configured",
                "Setup is already complete",
            ));
        }

        if sf.setup_state != SetupState::IdpConfigured {
            return Err(api_err(
                StatusCode::CONFLICT,
                "invalid_state",
                format!(
                    "Owner OIDC can only be started in idp_configured state, current: {}",
                    sf.setup_state
                ),
            ));
        }

        validate_session(&mut sf, &headers)?;
        let session_hash = sf
            .setup_session
            .as_ref()
            .map(|session| session.hash.clone())
            .ok_or_else(|| {
                api_err(
                    StatusCode::UNAUTHORIZED,
                    "no_session",
                    "No active setup session",
                )
            })?;

        let (runtime_mode, remote_auth_mode) = load_setup_oidc_modes(&state).await?;
        if runtime_mode != RuntimeMode::Remote || remote_auth_mode != RemoteAuthMode::Oidc {
            return Err(api_err(
                StatusCode::FORBIDDEN,
                "mode_restricted",
                "OIDC owner setup requires remote runtime with oidc auth mode",
            ));
        }

        let oidc_config = oidc_config_from_state_file(&sf, &state.encryption_key)?;
        let generation = state
            .pending_auth
            .lock()
            .await
            .setup_generation()
            .to_string();
        let setup_authorization = SetupOidcAuthorization::from_state(
            &sf,
            generation,
            session_hash,
            req.redirect_uri.clone(),
        )
        .ok_or_else(|| {
            api_err(
                StatusCode::CONFLICT,
                "oidc_not_configured",
                "OIDC configuration is missing",
            )
        })?;

        // Persist the bumped session expiry
        store.save(&sf).await.map_err(|e| {
            error!(error = %e, "failed to save setup state");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to save setup state",
            )
        })?;
        (setup_authorization, oidc_config)
    };

    let issuer = IssuerUrl::new(oidc_config.issuer_url).map_err(|e| {
        error!(error = %e, "invalid issuer URL");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "oidc_config_error",
            "Invalid OIDC issuer URL",
        )
    })?;

    let http_client = build_http_client()?;
    let provider_metadata = CoreProviderMetadata::discover_async(issuer, &http_client)
        .await
        .map_err(|e| {
            error!(error = %e, "OIDC discovery failed");
            api_err(
                StatusCode::BAD_GATEWAY,
                "oidc_discovery_error",
                "Failed to discover OIDC provider",
            )
        })?;

    let oidc_client_id = ClientId::new(oidc_config.client_id);
    let oidc_client_secret = oidc_config.client_secret.map(ClientSecret::new);

    let client = openidconnect::core::CoreClient::from_provider_metadata(
        provider_metadata,
        oidc_client_id,
        oidc_client_secret,
    )
    .set_redirect_uri(RedirectUrl::new(req.redirect_uri.clone()).map_err(|e| {
        error!(error = %e, "invalid redirect URI");
        api_err(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            "Invalid redirect URI",
        )
    })?);

    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();

    let (auth_url, csrf_state, nonce) = client
        .authorize_url(
            AuthenticationFlow::<openidconnect::core::CoreResponseType>::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        )
        .add_scope(Scope::new("email".to_string()))
        .set_pkce_challenge(pkce_challenge)
        .url();

    let state_value = csrf_state.secret().clone();

    commit_setup_oidc_pending(
        &state,
        state_value.clone(),
        PendingAuth {
            pkce_verifier,
            nonce,
            redirect_uri: req.redirect_uri,
            created_at: now_unix(),
            setup: Some(setup_authorization),
        },
    )
    .await?;

    Ok(Json(SetupOidcStartResponse {
        authorization_url: auth_url.to_string(),
        state: state_value,
    }))
}

/// `POST /v1/setup/owner/verify-oidc`
///
/// Completes the setup OIDC flow. Exchanges the authorization code for tokens,
/// extracts email + oidc_subject from the ID token, and creates the owner.
///
/// Requires a valid setup session and `setup_state == IdpConfigured`.
async fn setup_oidc_verify(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SetupOidcVerifyRequest>,
) -> ApiResult<SetupOidcVerifyResponse> {
    info!("verify-oidc: request received");

    // Once setup is complete, reject deterministically before inspecting or
    // consuming callback state. The later check remains necessary in case the
    // instance becomes ready while this request is in flight.
    {
        let store = state.store.lock().await;
        let sf = store.load().await.map_err(|e| {
            error!(error = %e, "failed to load setup state");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to load setup state",
            )
        })?;
        if sf.setup_state == SetupState::Ready {
            return Err(api_err(
                StatusCode::CONFLICT,
                "already_configured",
                "Setup is already complete",
            ));
        }
    }

    let pending = {
        let mut pending_map = state.pending_auth.lock().await;
        pending_map.remove(&req.state).ok_or_else(|| {
            api_err(
                StatusCode::BAD_REQUEST,
                "invalid_state",
                "Unknown or expired OIDC state parameter",
            )
        })?
    };

    if now_unix() - pending.created_at >= 600 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "auth_expired",
            "OIDC authorization request has expired",
        ));
    }

    let setup_authorization = pending.setup.clone().ok_or_else(|| {
        api_err(
            StatusCode::BAD_REQUEST,
            "invalid_state",
            "OIDC state does not belong to a setup flow",
        )
    })?;
    let redirect_uri = pending.redirect_uri.clone();
    let oidc_config =
        validate_setup_oidc_callback(&state, &setup_authorization, &redirect_uri).await?;

    info!("verify-oidc: session validated");

    info!("verify-oidc: pending auth found, starting token exchange");

    let (email, subject) = {
        let issuer = IssuerUrl::new(oidc_config.issuer_url.clone()).map_err(|e| {
            error!(error = %e, "invalid issuer URL");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "oidc_config_error",
                "Invalid OIDC issuer URL",
            )
        })?;

        info!(issuer = %oidc_config.issuer_url, "verify-oidc: starting OIDC discovery");

        let http_client = build_http_client()?;
        let provider_metadata = CoreProviderMetadata::discover_async(issuer, &http_client)
            .await
            .map_err(|e| {
                error!(error = %e, "OIDC discovery failed");
                api_err(
                    StatusCode::BAD_GATEWAY,
                    "oidc_discovery_error",
                    "Failed to discover OIDC provider",
                )
            })?;

        info!("verify-oidc: discovery complete, exchanging code for tokens");

        let oidc_client_id = ClientId::new(oidc_config.client_id);
        let oidc_client_secret = oidc_config.client_secret.map(ClientSecret::new);

        let client = openidconnect::core::CoreClient::from_provider_metadata(
            provider_metadata,
            oidc_client_id,
            oidc_client_secret,
        )
        .set_redirect_uri(RedirectUrl::new(redirect_uri.clone()).map_err(|e| {
            error!(error = %e, "invalid redirect URI");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "oidc_config_error",
                "Invalid redirect URI",
            )
        })?);

        let code_request = client
            .exchange_code(AuthorizationCode::new(req.code))
            .map_err(|e| {
                error!(error = %e, "OIDC token endpoint not configured");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "oidc_config_error",
                    "Token endpoint not available",
                )
            })?;

        let token_response = code_request
            .set_pkce_verifier(pending.pkce_verifier)
            .request_async(&http_client)
            .await
            .map_err(|e| {
                error!(error = %e, "OIDC token exchange failed");
                api_err(
                    StatusCode::BAD_GATEWAY,
                    "token_exchange_error",
                    "Failed to exchange authorization code",
                )
            })?;

        info!("verify-oidc: token exchange complete, verifying ID token");

        let id_token = token_response.id_token().ok_or_else(|| {
            error!("no ID token in OIDC token response");
            api_err(
                StatusCode::BAD_GATEWAY,
                "missing_id_token",
                "Identity provider did not return an ID token",
            )
        })?;

        let id_token_verifier = client.id_token_verifier();
        let claims = id_token
            .claims(&id_token_verifier, &pending.nonce)
            .map_err(|e| {
                error!(error = %e, "ID token verification failed");
                api_err(
                    StatusCode::BAD_GATEWAY,
                    "id_token_verification_error",
                    "Failed to verify ID token",
                )
            })?;

        let subject = claims.subject().to_string();
        let email = claims
            .email()
            .map(|addr: &EndUserEmail| addr.to_string())
            .ok_or_else(|| {
                api_err(
                    StatusCode::BAD_GATEWAY,
                    "missing_email",
                    "ID token missing email claim",
                )
            })?;

        info!(email = %email, subject = %subject, "verify-oidc: ID token verified");

        (email, subject)
    };

    let session_expires_at = commit_setup_oidc_owner(
        &state,
        &setup_authorization,
        &redirect_uri,
        &email,
        &subject,
    )
    .await?;

    info!(email = %email, "verify-oidc: owner created, state -> OwnerCreated");

    Ok(Json(SetupOidcVerifyResponse {
        state: SetupState::OwnerCreated,
        owner_email: email,
        oidc_subject: subject,
        session_expires_at,
    }))
}

/// `POST /v1/setup/local-owner/create`
///
/// Creates the owner record without OIDC in local mode.
/// Requires a valid setup session and local runtime mode.
async fn setup_local_owner_create(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SetupLocalOwnerCreateRequest>,
) -> ApiResult<SetupLocalOwnerCreateResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    let runtime_mode = crate::instance_settings::load_runtime_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load runtime mode");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine runtime mode",
            )
        })?;
    if runtime_mode != RuntimeMode::Local {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "mode_restricted",
            "Local owner setup is only available in local mode",
        ));
    }

    if !matches!(
        sf.setup_state,
        SetupState::BootstrapPending | SetupState::IdpConfigured
    ) {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            format!(
                "Local owner creation requires bootstrap_pending or idp_configured state, current: {}",
                sf.setup_state
            ),
        ));
    }

    validate_session(&mut sf, &headers)?;

    let email = req.email.trim().to_lowercase();
    if email.is_empty() || !email.contains('@') {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "A valid owner email is required",
        ));
    }

    let now = now_unix();
    sf.owner = Some(OwnerRecord {
        email: email.clone(),
        oidc_subject: Some(local_subject_for_email(&email)),
        created_at: now,
    });
    sf.setup_state = SetupState::OwnerCreated;
    sf.updated_at = now;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    Ok(Json(SetupLocalOwnerCreateResponse {
        state: SetupState::OwnerCreated,
        owner_email: email,
        session_expires_at: sf.setup_session.as_ref().map(|s| s.expires_at),
    }))
}

async fn complete_setup(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<SetupCompleteResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    // State gates first — deterministic 409 regardless of session state
    if sf.setup_state == SetupState::Ready {
        return Err(api_err(
            StatusCode::CONFLICT,
            "already_configured",
            "Setup is already complete",
        ));
    }

    if sf.setup_state != SetupState::OwnerCreated {
        return Err(api_err(
            StatusCode::CONFLICT,
            "invalid_state",
            format!(
                "Setup can only be completed in owner_created state, current: {}",
                sf.setup_state
            ),
        ));
    }

    validate_session(&mut sf, &headers)?;

    let runtime_mode = crate::instance_settings::load_runtime_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load runtime mode for setup completion");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine runtime mode",
            )
        })?;
    let remote_auth_mode = crate::instance_settings::load_remote_auth_mode(&state.db)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load remote auth mode for setup completion");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to determine remote auth mode",
            )
        })?;

    if runtime_mode == RuntimeMode::Remote {
        match remote_auth_mode {
            RemoteAuthMode::Oidc => {
                if sf.oidc_config.is_none() {
                    return Err(api_err(
                        StatusCode::CONFLICT,
                        "remote_auth_not_configured",
                        "Remote OIDC authentication is not configured",
                    ));
                }
            }
            RemoteAuthMode::TrustedProxy => {
                let row = sqlx::query(
                    "SELECT user_email_header FROM trusted_proxy_settings WHERE id = 1",
                )
                .fetch_optional(&state.db)
                .await
                .map_err(|e| {
                    error!(error = %e, "failed to load trusted proxy settings for setup completion");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "store_error",
                        "Failed to load trusted proxy settings",
                    )
                })?;
                let Some(row) = row else {
                    return Err(api_err(
                        StatusCode::CONFLICT,
                        "remote_auth_not_configured",
                        "Trusted proxy authentication is not configured",
                    ));
                };
                let header_value: String = row.try_get("user_email_header").unwrap_or_else(|_| {
                    crate::instance_settings::DEFAULT_TRUSTED_PROXY_EMAIL_HEADER.to_string()
                });
                if crate::instance_settings::normalize_header_name(&header_value).is_none() {
                    return Err(api_err(
                        StatusCode::CONFLICT,
                        "trusted_proxy_config_invalid",
                        "Trusted proxy email header configuration is invalid",
                    ));
                }
            }
        }
    }

    let now = now_unix();
    if let Some(owner) = sf.owner.as_mut()
        && owner.oidc_subject.is_none()
    {
        owner.oidc_subject = Some(local_subject_for_email(&owner.email));
    }
    let instance_id = sf.instance_id.clone();

    // Insert owner into users table before marking setup ready. That prevents
    // a half-ready instance with no usable owner if user creation fails.
    if let Some(ref owner) = sf.owner {
        let oidc_subject = owner
            .oidc_subject
            .clone()
            .unwrap_or_else(|| local_subject_for_email(&owner.email));
        let user_id = uuid::Uuid::new_v4().to_string();
        let pool = &state.db;

        sqlx::query(
            "INSERT INTO users (id, email, oidc_subject, display_name, role, status, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, 'owner', 'active', ?5, ?5) \
             ON CONFLICT(email) DO UPDATE SET \
                oidc_subject = excluded.oidc_subject, \
                display_name = excluded.display_name, \
                role = 'owner', \
                status = 'active', \
                updated_at = excluded.updated_at",
        )
        .bind(&user_id)
        .bind(&owner.email)
        .bind(&oidc_subject)
        .bind(&owner.email)
        .bind(now)
        .execute(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to insert owner user");
            api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to create owner user")
        })?;

        let owner_user_id: String =
            sqlx::query_scalar("SELECT id FROM users WHERE lower(email) = lower(?1) LIMIT 1")
                .bind(&owner.email)
                .fetch_one(pool)
                .await
                .map_err(|e| {
                    error!(error = %e, "failed to resolve owner user id");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "store_error",
                        "Failed to load owner user",
                    )
                })?;

        let _ = write_audit_log(
            pool,
            Some(&owner_user_id),
            "owner_created",
            "user",
            Some(&owner_user_id),
            None,
        )
        .await;

        info!(email = %owner.email, "owner user created in users table");
    }

    sf.setup_state = SetupState::Ready;
    sf.setup_session = None; // Clear session on completion
    sf.updated_at = now;

    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    Ok(Json(SetupCompleteResponse {
        state: SetupState::Ready,
        instance_id,
    }))
}

/// `GET /v1/setup/summary`
///
/// Returns a summary of the current setup configuration including issuer URL
/// and owner email. Session-gated — requires a valid setup session token.
async fn setup_summary(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<SetupSummaryResponse> {
    let store = state.store.lock().await;
    let mut sf = store.load().await.map_err(|e| {
        error!(error = %e, "failed to load setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to load setup state",
        )
    })?;

    validate_session(&mut sf, &headers)?;

    // Persist the bumped session expiry
    store.save(&sf).await.map_err(|e| {
        error!(error = %e, "failed to save setup state");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to save setup state",
        )
    })?;

    let has_client_secret = sf.oidc_secret.is_some();
    Ok(Json(SetupSummaryResponse {
        instance_id: sf.instance_id,
        state: sf.setup_state,
        issuer_url: sf.oidc_config.as_ref().map(|c| c.issuer_url.clone()),
        client_id: sf.oidc_config.as_ref().map(|c| c.client_id.clone()),
        has_client_secret,
        owner_email: sf.owner.as_ref().map(|o| o.email.clone()),
    }))
}

// ── Router builder ──────────────────────────────────────────────

/// Build the Axum router with all setup and auth endpoints, given a `SetupStore`,
/// the AES-256 encryption key for secrets at rest, and a Prometheus metrics handle.
pub async fn build_router(
    store: SetupStore,
    encryption_key: Vec<u8>,
    metrics_handle: PrometheusHandle,
) -> anyhow::Result<Router> {
    build_router_with_recovery(
        store,
        encryption_key,
        metrics_handle,
        local_recovery::RecoveryCapabilityStore::default(),
    )
    .await
}

pub async fn build_router_with_recovery(
    store: SetupStore,
    encryption_key: Vec<u8>,
    metrics_handle: PrometheusHandle,
    recovery_capabilities: local_recovery::RecoveryCapabilityStore,
) -> anyhow::Result<Router> {
    let session_store = SessionStore::new(store.pool().clone());
    let enforcer = rbac::init_enforcer().await?;
    let sched = scheduler::Scheduler::new(1000);

    // Reload pending builds from DB into scheduler queue
    {
        let pool = store.pool();
        if let Err(e) = sched.reload_pending(pool).await {
            tracing::error!(error = %e, "failed to reload pending builds into scheduler");
        }
        match environments::fail_interrupted_promotions(pool).await {
            Ok(0) => {}
            Ok(count) => {
                tracing::warn!(
                    count,
                    "marked promotions interrupted by the restart as failed"
                );
            }
            Err(e) => {
                tracing::error!(error = %e, "failed to mark interrupted promotions as failed");
            }
        }
        // Pipelines that still hold their own signing files move them into
        // the app's signing library, keeping the same keys.
        match signing_adoption::adopt_pipeline_signing(pool, &encryption_key, None).await {
            Ok(report) if report.linked > 0 || report.skipped > 0 => {
                info!(
                    created = report.created,
                    linked = report.linked,
                    skipped = report.skipped,
                    "moved pipeline signing files into the signing library"
                );
            }
            Ok(_) => {}
            Err(e) => {
                tracing::error!(error = %e, "failed to move pipeline signing files into the signing library");
            }
        }
    }

    let external_access_network =
        match instance_settings::load_effective_external_access_network_settings(store.pool()).await
        {
            Ok(settings) => settings,
            Err(error) => {
                warn!(error = %error, "failed to load external access network settings; falling back to defaults");
                instance_settings::EffectiveExternalAccessNetworkSettings {
                    public_url: None,
                    artifact_delivery_url: None,
                    allowed_origins: instance_settings::default_allowed_origins(),
                    source: oore_contract::ExternalAccessNetworkSource::Default,
                    updated_at: None,
                }
            }
        };

    let allowed_origins_state =
        Arc::new(RwLock::new(external_access_network.allowed_origins.clone()));
    let public_url_state = Arc::new(RwLock::new(external_access_network.public_url.clone()));

    // Initialize artifact storage backend from DB settings.
    let storage_backend = storage::load_backend(
        store.pool(),
        &encryption_key,
        external_access_network.public_url.clone(),
    )
    .await;

    info!(
        source = ?external_access_network.source,
        public_url = ?external_access_network.public_url,
        artifact_delivery_url = ?external_access_network.artifact_delivery_url,
        origins = ?external_access_network.allowed_origins,
        "configured External Access network settings"
    );
    info!(
        max_bytes = artifacts::MAX_LOCAL_UPLOAD_BYTES,
        "configured local artifact upload size limit"
    );

    let db = store.pool().clone();
    let release_store = release_store::PlayReleaseStoreClient::new(
        db.clone(),
        Zeroizing::new(encryption_key.clone()),
    )?;
    let webhook_wake =
        integrations::webhooks::start_webhook_processor(db.clone(), encryption_key.clone());
    let release_store_pool = db.clone();
    let release_store_key = encryption_key.clone();
    let shared_state = Arc::new(AppState {
        store: Mutex::new(store),
        db,
        sessions: session_store,
        pending_auth: Mutex::new(PendingAuthStore::default()),
        encryption_key: Zeroizing::new(encryption_key),
        enforcer,
        bootstrap_failures: Mutex::new(BootstrapFailureBudget::default()),
        scheduler: sched.clone(),
        webhook_wake,
        storage: Arc::new(RwLock::new(storage_backend)),
        stream_tokens: logs::StreamTokenStore::new(),
        events: Arc::new(events::EventHub::new()),
        allowed_origins: allowed_origins_state.clone(),
        public_url: public_url_state,
        runtime_update: runtime_updates::new_state(),
        recovery_capabilities,
        release_store: Arc::new(app_store_publish::StoreRouter::new(
            app_store_publish::AppStoreReleaseClient::new(
                release_store_pool,
                Zeroizing::new(release_store_key),
            ),
            Arc::new(release_store),
        )),
        device_login: device_login::DeviceLoginLimiter::default(),
        api_router: std::sync::OnceLock::new(),
        mcp_oauth: mcp::oauth::OAuthState::default(),
    });

    // Start background tasks (lease timeout, build timeout, heartbeat monitor)
    {
        let pool = shared_state.db.clone();
        background::start_background_tasks(
            pool.clone(),
            sched.clone(),
            shared_state.storage.clone(),
        );
        events::start_change_watcher(pool.clone(), sched.clone(), shared_state.events.clone());
        commit_checks::start_commit_check_reporter(
            pool.clone(),
            shared_state.encryption_key.to_vec(),
        );
        personal::start_personal_mailer(pool.clone(), shared_state.encryption_key.to_vec());
        web_push::start_web_push_notifier(pool.clone(), shared_state.encryption_key.to_vec());
        notification_dispatch::start_notification_dispatcher(
            pool,
            sched,
            shared_state.encryption_key.to_vec(),
        );
        integrations::gitlab::start_credential_health_monitor(shared_state.clone());
        app_store_publish::start_release_monitor(shared_state.clone());
        background::start_release_rollout_monitor(shared_state.clone());
        store_vitals::start_store_vitals_monitor(shared_state.clone());
        store_sync::start_store_sync(shared_state.clone());
        pipeline_schedules::start_schedule_monitor(shared_state.clone());
        ai_explain::start_auto_explain_monitor(shared_state.clone());
    }

    let allowed_origins_for_cors = allowed_origins_state.clone();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _request| {
            let Ok(value) = origin.to_str() else {
                return false;
            };
            match allowed_origins_for_cors.try_read() {
                Ok(guard) => guard.iter().any(|allowed| allowed == value),
                Err(_) => false,
            }
        }))
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            idempotency::IDEMPOTENCY_KEY,
            axum::http::HeaderName::from_static("last-event-id"),
        ])
        .expose_headers([idempotency::IDEMPOTENT_REPLAYED]);

    // Webhook routes are mounted OUTSIDE the CORS layer since they're called by providers
    let webhook_routes = Router::new()
        .route(
            "/v1/webhooks/github",
            post(integrations::webhooks::github_webhook),
        )
        .route(
            "/v1/webhooks/gitlab",
            post(integrations::webhooks::gitlab_webhook),
        )
        .with_state(shared_state.clone());

    // GitHub App manifest flow routes — browser-navigated, return HTML, no auth middleware
    // (authentication is via encrypted state token in query params)
    let github_flow_routes = Router::new()
        .route(
            "/v1/integrations/github/create",
            get(integrations::github::github_create_page),
        )
        .route(
            "/v1/integrations/github/callback",
            get(integrations::github::github_callback),
        )
        .route(
            "/v1/integrations/github/installed",
            get(integrations::github::github_installed),
        )
        .with_state(shared_state.clone());

    // GitLab OAuth callback route — browser-navigated, unauthenticated
    let gitlab_flow_routes = Router::new()
        .route(
            "/v1/integrations/gitlab/callback",
            get(integrations::gitlab::gitlab_callback),
        )
        .with_state(shared_state.clone());

    // Requests that start something take an Idempotency-Key.
    let idem = || axum_mw::from_fn_with_state(shared_state.clone(), idempotency::idempotent);

    let router = Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/v1/public/setup-status", get(setup_status))
        .route("/v1/openapi.json", get(meta::get_openapi))
        .route("/v1/meta", get(meta::get_meta))
        .route("/v1/frontend/pair", post(frontend_pairing::pair))
        .route(
            "/v1/setup/bootstrap-token/verify",
            post(verify_bootstrap_token),
        )
        .route("/v1/setup/preferences", post(setup_preferences))
        .route("/v1/setup/oidc/configure", post(configure_oidc))
        .route(
            "/v1/setup/trusted-proxy/configure",
            post(setup_trusted_proxy_configure),
        )
        .route("/v1/setup/owner/start-oidc", post(setup_oidc_start))
        .route("/v1/setup/owner/verify-oidc", post(setup_oidc_verify))
        .route(
            "/v1/setup/owner/claim-trusted-proxy",
            post(setup_owner_claim_trusted_proxy),
        )
        .route(
            "/v1/setup/local-owner/create",
            post(setup_local_owner_create),
        )
        .route("/v1/setup/complete", post(complete_setup))
        .route("/v1/setup/summary", get(setup_summary))
        // Auth endpoints (only functional when setup_state == Ready)
        .route("/v1/auth/oidc/start", get(auth::oidc_start))
        .route("/v1/auth/oidc/callback", post(auth::oidc_callback))
        .route("/v1/auth/local/login", post(auth::local_login))
        .route(
            "/v1/auth/trusted-proxy/login",
            post(auth::trusted_proxy_login),
        )
        .route("/v1/auth/logout", post(auth::logout))
        .route("/v1/auth/device/start", post(device_login::start))
        .route("/v1/auth/device/token", post(device_login::poll))
        .route(
            "/v1/auth/device/requests/{user_code}",
            get(device_login::get_request),
        )
        .route(
            "/v1/auth/device/requests/{user_code}/approve",
            post(device_login::approve),
        )
        .route(
            "/v1/auth/device/requests/{user_code}/deny",
            post(device_login::deny),
        )
        .route(
            "/v1/mcp/oauth/requests/{request}",
            get(mcp::oauth::get_request),
        )
        .route(
            "/v1/mcp/oauth/requests/{request}/approve",
            post(mcp::oauth::approve),
        )
        .route(
            "/v1/mcp/oauth/requests/{request}/deny",
            post(mcp::oauth::deny),
        )
        // User management endpoints
        .route("/v1/users/me", get(users::get_me))
        .route(
            "/v1/users/me/notification-preferences",
            get(personal::get_preferences).put(personal::update_preferences),
        )
        .route("/v1/users/me/inbox", get(personal::get_inbox))
        .route(
            "/v1/builds/{build_id}/installs",
            get(testers::list_build_installs),
        )
        .route(
            "/v1/builds/{build_id}/shares",
            get(testers::list_build_shares).merge(post(testers::send_build_to_group).layer(idem())),
        )
        .route(
            "/v1/builds/{build_id}/keep",
            axum::routing::put(testers::keep_build).delete(testers::unkeep_build),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/latest-links",
            get(testers::list_latest_links).post(testers::create_latest_link),
        )
        .route(
            "/v1/latest-links/{link_id}",
            axum::routing::delete(testers::delete_latest_link),
        )
        .route(
            "/v1/tester-groups",
            get(testers::list_tester_groups).post(testers::create_tester_group),
        )
        .route(
            "/v1/tester-groups/{group_id}",
            axum::routing::put(testers::update_tester_group).delete(testers::delete_tester_group),
        )
        .route("/v1/feedback/recent", get(testers::list_recent_feedback))
        .route(
            "/v1/pipelines/{pipeline_id}/device-registrations",
            post(device_registration::create_registration),
        )
        .route(
            "/v1/device-registrations/{registration_id}",
            get(device_registration::get_registration),
        )
        .route("/v1/web-push/config", get(web_push::get_config))
        .route("/v1/web-push/subscriptions", post(web_push::subscribe))
        .route("/v1/web-push/unsubscribe", post(web_push::unsubscribe))
        .route("/v1/web-push/test", post(web_push::send_test))
        .route("/v1/users/me/digest", get(personal::get_digest))
        .route("/v1/users/me/digest/send", post(personal::send_digest_now))
        .route(
            "/v1/projects/{project_id}/favorite",
            put(personal::add_favorite).delete(personal::remove_favorite),
        )
        .route(
            "/v1/system/update",
            get(runtime_updates::get_status).post(runtime_updates::start_update),
        )
        .route(
            "/v1/system/update/preflight",
            get(runtime_updates::get_preflight),
        )
        .route("/v1/users", get(users::list_users))
        .route("/v1/users/invite", post(users::invite_user))
        .route("/v1/service-accounts", post(users::create_service_account))
        .route(
            "/v1/users/{user_id}/role",
            axum::routing::patch(users::update_user_role),
        )
        .route(
            "/v1/users/{user_id}",
            axum::routing::delete(users::delete_user),
        )
        .route("/v1/users/{user_id}/enable", post(users::re_enable_user))
        // Instance settings endpoints
        .route(
            "/v1/settings/artifact-storage",
            get(instance_settings::get_artifact_storage_settings)
                .put(instance_settings::update_artifact_storage_settings),
        )
        .route(
            "/v1/settings/preferences",
            get(instance_settings::get_instance_preferences)
                .put(instance_settings::update_instance_preferences),
        )
        .route(
            "/v1/settings/ai",
            get(ai_explain::get_ai_settings).put(ai_explain::update_ai_settings),
        )
        .route("/v1/settings/ai/test", post(ai_explain::test_ai_settings))
        .route(
            "/v1/settings/external-access/network",
            get(instance_settings::get_external_access_network_settings)
                .put(instance_settings::update_external_access_network_settings),
        )
        .route(
            "/v1/settings/external-access/trusted-proxy",
            get(instance_settings::get_external_access_trusted_proxy_settings)
                .put(instance_settings::update_external_access_trusted_proxy_settings),
        )
        .route(
            "/v1/settings/external-access/preflight",
            get(instance_settings::get_external_access_preflight),
        )
        .route(
            "/v1/settings/external-access/oidc",
            get(instance_settings::get_external_access_oidc)
                .put(instance_settings::configure_external_access_oidc),
        )
        .route(
            "/v1/settings/external-access/oidc/test-connection",
            post(instance_settings::test_oidc_connection),
        )
        // Notification channel settings
        .route(
            "/v1/settings/notification-channels",
            get(notification_channels::list_notification_channels)
                .post(notification_channels::create_notification_channel),
        )
        .route(
            "/v1/settings/notification-channels/{id}",
            get(notification_channels::get_notification_channel)
                .put(notification_channels::update_notification_channel)
                .delete(notification_channels::delete_notification_channel),
        )
        .route(
            "/v1/settings/notification-channels/{id}/test",
            post(notification_channels::test_notification_channel),
        )
        .route(
            "/v1/settings/notification-channels/{id}/deliveries",
            get(notification_channels::list_deliveries),
        )
        // Integration management endpoints
        .route("/v1/integrations", get(integrations::list_integrations))
        .route(
            "/v1/integration-repositories",
            get(integrations::list_source_repositories),
        )
        .route("/v1/operator-incidents", get(incidents::list_incidents))
        .route(
            "/v1/operator-incidents/{id}/read",
            post(incidents::mark_incident_read),
        )
        .route("/v1/integrations/{id}", get(integrations::get_integration))
        .route(
            "/v1/integrations/{id}",
            axum::routing::delete(integrations::delete_integration),
        )
        .route(
            "/v1/integrations/{id}/repositories",
            get(integrations::list_repositories),
        )
        .route(
            "/v1/integration-repositories/{id}/avatar",
            get(integrations::repository_avatar),
        )
        .route(
            "/v1/integration-repositories/{id}/gitlab-webhook-secret",
            post(integrations::gitlab::rotate_repository_webhook_secret),
        )
        .route(
            "/v1/integrations/github/start",
            post(integrations::github::github_start),
        )
        .route(
            "/v1/integrations/github/complete",
            post(integrations::github::github_complete),
        )
        .route(
            "/v1/integrations/{id}/installations",
            get(integrations::list_installations).post(integrations::sync_installations),
        )
        .route(
            "/v1/integrations/gitlab/start",
            post(integrations::gitlab::gitlab_start),
        )
        .route(
            "/v1/integrations/gitlab/authorize",
            post(integrations::gitlab::gitlab_authorize),
        )
        .route(
            "/v1/integrations/{id}/gitlab-token/check",
            post(integrations::gitlab::check_personal_token),
        )
        .route(
            "/v1/integrations/{id}/gitlab-token",
            axum::routing::put(integrations::gitlab::replace_personal_token),
        )
        .route(
            "/v1/integrations/local-git",
            get(integrations::local_git::list_local_git_integrations)
                .post(integrations::local_git::create_local_git_integration),
        )
        .route(
            "/v1/integrations/local-git/directories",
            get(integrations::local_git::browse_local_git_directories),
        )
        .route(
            "/v1/integrations/local-git/{id}",
            axum::routing::delete(integrations::local_git::delete_local_git_integration),
        )
        // Project endpoints
        .route(
            "/v1/projects",
            get(projects::list_projects).post(projects::create_project),
        )
        .route(
            "/v1/projects/sample",
            post(sample_app::create_sample_project),
        )
        .route(
            "/v1/projects/{project_id}",
            get(projects::get_project)
                .patch(projects::update_project)
                .delete(projects::delete_project),
        )
        .route(
            "/v1/projects/{project_id}/repository-workflows",
            get(repository_workflows::discover_repository_workflows),
        )
        .route(
            "/v1/projects/{project_id}/app-detection",
            get(repository_workflows::detect_project_app),
        )
        .route(
            "/v1/projects/{project_id}/repository-config-files",
            get(repository_config_files::list_repository_config_files),
        )
        .route(
            "/v1/projects/{project_id}/repository-config-files/refresh",
            post(repository_config_files::refresh_repository_config_files),
        )
        // Project member endpoints
        .route(
            "/v1/projects/{project_id}/members",
            get(project_members::list_project_members).post(project_members::add_project_member),
        )
        .route(
            "/v1/projects/{project_id}/members/candidates",
            get(project_members::list_project_member_candidates),
        )
        .route(
            "/v1/projects/{project_id}/members/{user_id}",
            axum::routing::patch(project_members::update_project_member)
                .delete(project_members::remove_project_member),
        )
        // Pipeline endpoints
        .route(
            "/v1/projects/{project_id}/pipelines",
            get(pipelines::list_pipelines).post(pipelines::create_pipeline),
        )
        .route(
            "/v1/pipelines/{pipeline_id}",
            get(pipelines::get_pipeline)
                .patch(pipelines::update_pipeline)
                .delete(pipelines::delete_pipeline),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/workflows",
            get(pipelines::list_pipeline_workflows),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/workflow-settings",
            get(signing_identities::list_pipeline_workflow_settings),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/workflow-settings/{workflow}",
            put(signing_identities::update_pipeline_workflow_settings),
        )
        .route(
            "/v1/projects/{project_id}/signing-identities",
            get(signing_identities::list_signing_identities)
                .post(signing_identities::create_signing_identity),
        )
        .route(
            "/v1/projects/{project_id}/signing-identities/{identity_id}",
            patch(signing_identities::update_signing_identity)
                .delete(signing_identities::delete_signing_identity),
        )
        .route("/v1/pipelines", get(pipelines::list_all_pipelines))
        .route("/v1/pipelines/validate", post(pipelines::validate_pipeline))
        .route("/v1/pipelines/plan", post(pipelines::plan_pipeline))
        .route(
            "/v1/pipelines/export-yaml",
            post(pipelines::export_pipeline_yaml),
        )
        .route(
            "/v1/pipelines/import-yaml",
            post(pipelines::import_pipeline_yaml),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/android-signing",
            get(pipeline_signing::get_pipeline_android_signing)
                .put(pipeline_signing::update_pipeline_android_signing),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/ios-signing",
            get(pipeline_ios_signing::get_pipeline_ios_signing)
                .put(pipeline_ios_signing::update_pipeline_ios_signing)
                .layer(DefaultBodyLimit::max(
                    pipeline_ios_signing::MAX_IOS_SIGNING_REQUEST_BYTES,
                )),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/publish/app-store",
            get(app_store_publish::get_pipeline_app_store_publish)
                .put(app_store_publish::update_pipeline_app_store_publish),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/ios-signing/sync",
            post(pipeline_ios_signing::sync_pipeline_ios_signing).layer(DefaultBodyLimit::max(
                pipeline_ios_signing::MAX_IOS_SIGNING_REQUEST_BYTES,
            )),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/ios-signing/devices",
            get(pipeline_ios_signing::list_pipeline_ios_devices),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/ios-signing/devices/register",
            post(pipeline_ios_signing::register_pipeline_ios_device),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/publish/google-play",
            get(pipeline_publish::get_pipeline_google_play_publish)
                .put(pipeline_publish::update_pipeline_google_play_publish),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/publish/readiness",
            get(store_readiness::get_pipeline_publish_readiness),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/publish/google-play/test-credentials",
            post(pipeline_publish::test_pipeline_google_play_credentials),
        )
        // Shared App Store Connect API keys (private keys are never returned)
        .route(
            "/v1/projects/{project_id}/stores",
            get(store_connections::get_project_stores),
        )
        .route(
            "/v1/projects/{project_id}/stores/google-play",
            put(store_connections::update_project_google_play_connection)
                .delete(store_connections::delete_project_google_play_connection),
        )
        .route(
            "/v1/projects/{project_id}/stores/google-play/test",
            post(store_connections::test_project_google_play_connection),
        )
        .route(
            "/v1/projects/{project_id}/stores/app-store",
            put(store_connections::update_project_app_store_connection)
                .delete(store_connections::delete_project_app_store_connection),
        )
        .route(
            "/v1/projects/{project_id}/stores/app-store/test",
            post(store_connections::test_project_app_store_connection),
        )
        .route(
            "/v1/app-store-connect-keys",
            get(app_store_connect_keys::list_app_store_connect_keys)
                .post(app_store_connect_keys::create_app_store_connect_key),
        )
        .route(
            "/v1/app-store-connect-keys/{id}",
            axum::routing::put(app_store_connect_keys::update_app_store_connect_key)
                .delete(app_store_connect_keys::delete_app_store_connect_key),
        )
        // Secret endpoints (write-only; values are never returned)
        .route(
            "/v1/secrets",
            get(secrets::list_instance_secrets).post(secrets::create_instance_secret),
        )
        .route(
            "/v1/secrets/{name}",
            axum::routing::put(secrets::rotate_instance_secret)
                .delete(secrets::delete_instance_secret),
        )
        .route(
            "/v1/projects/{project_id}/secrets",
            get(secrets::list_project_secrets).post(secrets::create_project_secret),
        )
        .route(
            "/v1/projects/{project_id}/secrets/{name}",
            axum::routing::put(secrets::rotate_project_secret)
                .delete(secrets::delete_project_secret),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/secrets",
            get(secrets::list_pipeline_secrets).post(secrets::create_pipeline_secret),
        )
        .route(
            "/v1/pipelines/{pipeline_id}/secrets/{name}",
            axum::routing::put(secrets::rotate_pipeline_secret)
                .delete(secrets::delete_pipeline_secret),
        )
        // Build endpoints
        .route(
            "/v1/projects/{project_id}/builds",
            post(builds::create_build).layer(idem()),
        )
        .route(
            "/v1/projects/{project_id}/builds/changelog-preview",
            get(builds::preview_build_changelog),
        )
        .route(
            "/v1/approval-requests",
            get(approval_requests::list_approval_requests),
        )
        .route(
            "/v1/approval-requests/{approval_request_id}",
            get(approval_requests::get_approval_request),
        )
        .route(
            "/v1/approval-requests/{approval_request_id}/approve",
            post(approval_requests::approve_approval_request),
        )
        .route(
            "/v1/approval-requests/{approval_request_id}/deny",
            post(approval_requests::deny_approval_request),
        )
        .route("/v1/builds", get(builds::list_builds))
        .route("/v1/builds/actors", get(builds::list_build_actors))
        .route(
            "/v1/builds/insights",
            get(build_insights::get_build_insights),
        )
        .route("/v1/builds/trends", get(build_trends::get_build_trends))
        .route("/v1/store-vitals", get(store_vitals::get_store_vitals))
        .route(
            "/v1/store-vitals/refresh",
            post(store_vitals::refresh_store_vitals),
        )
        .route("/v1/builds/{build_id}", get(builds::get_build))
        .route("/v1/builds/{build_id}/cancel", post(builds::cancel_build))
        .route("/v1/builds/{build_id}/approve", post(builds::approve_build))
        .route("/v1/builds/{build_id}/reject", post(builds::reject_build))
        .route(
            "/v1/builds/{build_id}/rerun",
            post(builds::rerun_build).layer(idem()),
        )
        .route(
            "/v1/builds/{build_id}/rehearsal",
            get(rehearsals::get_build_rehearsal),
        )
        .route(
            "/v1/builds/{build_id}/diagnosis",
            get(build_diagnosis::get_build_diagnosis),
        )
        .route(
            "/v1/builds/{build_id}/explanation",
            get(ai_explain::get_build_explanation).post(ai_explain::explain_build),
        )
        .route(
            "/v1/builds/{build_id}/failure-hint",
            get(build_failure_hint::get_build_failure_hint),
        )
        .route(
            "/v1/builds/{build_id}/retry-step",
            post(step_retry::retry_build_step),
        )
        .route(
            "/v1/builds/{build_id}/tests",
            get(test_results::get_build_test_results),
        )
        .route(
            "/v1/builds/{build_id}/analysis",
            get(build_analysis::get_build_analysis),
        )
        .route(
            "/v1/builds/{build_id}/feedback",
            get(build_feedback::list_build_feedback),
        )
        .route(
            "/v1/builds/{build_id}/feedback",
            post(build_feedback::create_build_feedback).layer(DefaultBodyLimit::max(
                build_feedback::MAX_FEEDBACK_REQUEST_BYTES,
            )),
        )
        .route(
            "/v1/builds/{build_id}/feedback/{feedback_id}/screenshot",
            get(build_feedback::get_build_feedback_screenshot),
        )
        // Audit log endpoints
        .route("/v1/audit-logs", get(audit_logs::list_audit_logs))
        .route(
            "/v1/audit-logs/activity",
            get(audit_logs::get_audit_log_activity),
        )
        .route(
            "/v1/releases",
            get(releases::list_releases)
                .merge(post(releases::create_release_handler).layer(idem())),
        )
        .route(
            "/v1/releases/store-sync",
            post(store_sync::sync_store_releases),
        )
        .route("/v1/releases/{release_id}", get(releases::get_release))
        .route(
            "/v1/releases/{release_id}/{action}",
            post(releases::release_action).layer(idem()),
        )
        .route("/v1/release-events", get(releases::list_release_activity))
        .route(
            "/v1/projects/{project_id}/release-notes/{version_name}",
            get(version_notes::get_release_notes).put(version_notes::update_release_notes),
        )
        .route(
            "/v1/projects/{project_id}/release-notes/{version_name}/draft",
            get(version_notes::draft_release_notes),
        )
        .route(
            "/v1/release-freezes",
            get(release_freezes::list_release_freezes).put(release_freezes::set_release_freeze),
        )
        .route(
            "/v1/release-freezes/{freeze_id}",
            axum::routing::delete(release_freezes::delete_release_freeze),
        )
        .route(
            "/v1/projects/{project_id}/environments",
            get(environments::list_project_environments)
                .post(environments::create_project_environment),
        )
        .route(
            "/v1/projects/{project_id}/environments/{environment_id}",
            axum::routing::patch(environments::update_project_environment)
                .delete(environments::delete_project_environment),
        )
        .route(
            "/v1/projects/{project_id}/environments/{environment_id}/readiness",
            get(environments::get_promotion_readiness),
        )
        .route(
            "/v1/projects/{project_id}/promotions",
            post(environments::promote_build).layer(idem()),
        )
        .route(
            "/v1/projects/{project_id}/promotions/{promotion_id}/approve",
            post(environments::approve_promotion),
        )
        .route(
            "/v1/projects/{project_id}/promotions/{promotion_id}/reject",
            post(environments::reject_promotion),
        )
        // API token endpoints
        .route(
            "/v1/api-tokens",
            get(api_tokens::list_api_tokens_handler).post(api_tokens::create_api_token_handler),
        )
        .route(
            "/v1/api-tokens/{token_id}",
            axum::routing::delete(api_tokens::revoke_api_token_handler),
        )
        // Runner endpoints
        .route("/v1/runners/register", post(runners::register_runner))
        .route(
            "/v1/runners/{runner_id}",
            get(runners::get_runner)
                .patch(runners::update_runner)
                .delete(runners::delete_runner),
        )
        .route(
            "/v1/runners/{runner_id}/caches/purge",
            post(runners::purge_runner_caches),
        )
        .route(
            "/v1/runners/{runner_id}/heartbeat",
            post(runners::runner_heartbeat),
        )
        .route("/v1/runners/{runner_id}/claim", post(runners::claim_job))
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/gitlab/{*git_path}",
            get(integrations::gitlab::proxy_git_checkout)
                .post(integrations::gitlab::proxy_git_checkout),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/status",
            post(runners::update_job_status),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/identity",
            post(runners::report_build_identity),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}",
            get(runners::get_job_status),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/android-signing",
            get(pipeline_signing::get_job_android_signing),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/ios-signing",
            get(pipeline_ios_signing::get_job_ios_signing),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/secrets",
            get(secrets::get_job_secrets),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/publish",
            get(pipeline_publish::get_job_publish_plan),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/retry-artifacts",
            get(step_retry::get_job_retry_artifacts),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/publish-results",
            post(pipeline_publish::report_job_publish_result),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/rehearsal",
            post(rehearsals::report_job_rehearsal),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/app-store-preflight",
            post(store_readiness::check_job_app_store_preflight),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/test-results",
            post(test_results::report_job_test_results),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/analysis",
            post(build_analysis::report_job_analysis),
        )
        .route("/v1/runners", get(runners::list_runners))
        // Build log endpoints
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/logs",
            post(logs::append_build_logs),
        )
        .route("/v1/events", get(events::stream_events))
        .route("/v1/builds/{build_id}/logs", get(logs::get_build_logs))
        .route(
            "/v1/builds/{build_id}/logs/stream",
            get(logs::stream_build_logs),
        )
        .route(
            "/v1/builds/{build_id}/stream-token",
            post(logs::create_stream_token),
        )
        // Artifact endpoints
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/artifacts",
            post(artifacts::create_artifact),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/artifacts/{artifact_id}/complete",
            post(artifacts::complete_artifact),
        )
        .route(
            "/v1/runners/{runner_id}/jobs/{job_id}/artifacts/{artifact_id}/abort",
            post(artifacts::abort_artifact),
        )
        .route(
            "/v1/builds/{build_id}/artifacts",
            get(artifacts::list_artifacts),
        )
        .route(
            "/v1/builds/{build_id}/sizes",
            get(artifact_sizes::get_build_size_report),
        )
        .route(
            "/v1/projects/{project_id}/artifacts",
            get(artifacts::list_project_artifacts),
        )
        .route("/v1/artifacts/query", post(artifacts::list_build_artifacts))
        .route(
            "/v1/artifacts/{artifact_id}/download-link",
            post(artifacts::generate_download_link),
        )
        .route(
            "/v1/artifacts/{artifact_id}/install-link",
            post(artifact_install::create_install_link),
        )
        .route(
            "/v1/artifacts/local-upload/{token}",
            axum::routing::put(artifacts::upload_local_artifact)
                // Local artifact uploads can be large (APK/IPA), but must remain bounded.
                .layer(DefaultBodyLimit::max(artifacts::MAX_LOCAL_UPLOAD_BYTES)),
        )
        // Backend-agnostic local signed download URL (preferred)
        .route(
            "/v1/artifacts/download/{token}",
            get(artifacts::download_local_artifact),
        )
        // Backward-compatible legacy local download path
        .route(
            "/v1/artifacts/local-download/{token}",
            get(artifacts::download_local_artifact),
        )
        // ── Scoped download tokens (OOR-140) ──────────────────
        .route(
            "/v1/artifacts/{artifact_id}/scoped-token",
            post(artifact_tokens::create_scoped_token_handler),
        )
        .route(
            "/v1/artifacts/{artifact_id}/scoped-tokens",
            get(artifact_tokens::list_scoped_tokens_handler),
        )
        .route(
            "/v1/artifact-tokens/{token_id}",
            axum::routing::delete(artifact_tokens::revoke_scoped_token_handler),
        )
        .route(
            "/v1/artifacts/dl/{token}",
            get(artifact_tokens::download_via_scoped_token),
        )
        .route(
            "/v1/artifacts/install/ios/{token}/manifest.plist",
            get(artifact_install::ios_install_manifest),
        )
        .route(
            "/install/artifact/{token}",
            get(artifact_tokens::download_via_scoped_token),
        )
        .route(
            "/install/ios/{token}/manifest.plist",
            get(artifact_install::ios_install_manifest),
        )
        .route("/install/latest/{token}", get(testers::open_latest_link))
        .route(
            "/install/register-device/{token}/profile.mobileconfig",
            get(device_registration::profile),
        )
        .route(
            "/install/register-device/{token}/callback",
            post(device_registration::callback).layer(DefaultBodyLimit::max(
                device_registration::MAX_CALLBACK_BYTES,
            )),
        )
        .route(
            "/install/register-device/{token}/done",
            get(device_registration::done),
        )
        .route(
            "/install/download/{token}",
            get(artifacts::download_local_artifact),
        )
        // ── Retention policy ────────────────────────────────────
        .route(
            "/v1/settings/retention",
            get(retention::get_retention_policy).put(retention::update_retention_policy),
        )
        .route(
            "/v1/settings/retention/last-cleanup",
            get(retention::get_last_cleanup),
        )
        .route(
            "/v1/projects/{project_id}/retention",
            get(retention::get_project_retention)
                .put(retention::update_project_retention)
                .delete(retention::delete_project_retention),
        )
        // Inside the auth scope: hold calls that wait for a person.
        .layer(axum_mw::from_fn_with_state(
            shared_state.clone(),
            approval_requests::hold_gated_calls,
        ))
        .layer(axum_mw::from_fn_with_state(
            shared_state.clone(),
            extractors::scope_request_auth,
        ))
        .layer(cors)
        .with_state(shared_state.clone())
        // Merge webhook routes (outside CORS)
        .merge(webhook_routes)
        // Merge GitHub App manifest flow routes (outside CORS — browser-navigated HTML pages)
        .merge(github_flow_routes)
        // Merge GitLab OAuth flow routes (outside CORS — browser-navigated)
        .merge(gitlab_flow_routes)
        // Merge the Prometheus /metrics endpoint (uses its own state)
        .merge(observability::metrics_router(metrics_handle))
        .layer(axum_mw::from_fn(
            error_catalog::normalize_extractor_rejection,
        ))
        .layer(axum_mw::from_fn(error_catalog::enrich_api_errors))
        // Request metrics middleware wraps all routes (including /metrics)
        .layer(axum_mw::from_fn(observability::track_http_metrics));

    // An approved call runs through every layer above, like an MCP tool.
    let _ = shared_state.api_router.set(router.clone());
    // MCP goes last: its tools call the API through every layer above.
    Ok(mcp::mount(router, shared_state))
}
