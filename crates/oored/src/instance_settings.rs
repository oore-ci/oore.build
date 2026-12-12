use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::Arc;

use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, header::HeaderName};
use ipnet::IpNet;
use oore_contract::{
    ArtifactStorageProvider, ArtifactStorageSettingsResponse, ConfigureExternalAccessOidcRequest,
    ConfigureExternalAccessOidcResponse, ExternalAccessNetworkSettings,
    ExternalAccessNetworkSettingsResponse, ExternalAccessNetworkSource,
    ExternalAccessPreflightCheck, ExternalAccessPreflightResponse, GetExternalAccessOidcResponse,
    InstancePreferences, InstancePreferencesResponse, KeyStorageMode, OidcConfigRecord,
    OidcSecretRecord, RemoteAuthMode, RuntimeMode, SetupState, TestOidcConnectionRequest,
    TestOidcConnectionResponse, TrustedProxySettingsPublic, TrustedProxySettingsResponse,
    UpdateArtifactStorageSettingsRequest, UpdateExternalAccessNetworkSettingsRequest,
    UpdateInstancePreferencesRequest, UpdateTrustedProxySettingsRequest, WarpgateTicketSource,
};
use sqlx::Row;
use tracing::info;

use crate::AppState;
use crate::crypto;
use crate::extractors::AuthUser;
use crate::rbac::check_permission;
use crate::storage;
use crate::util::{
    ApiFailure, ApiResult, SqliteRowExt, api_err, bad_request, conflict, constant_time_eq,
    forbidden, internal_err, log_bad_request, log_internal_err, map_store_error, not_found,
    now_unix, trim_opt, unauthorized,
};

pub const DEFAULT_ALLOWED_ORIGINS: [&str; 4] = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
];
pub const DEFAULT_TRUSTED_PROXY_EMAIL_HEADER: &str = "x-oore-user-email";
pub const TRUSTED_PROXY_SHARED_SECRET_HEADER: &str = "x-oore-trusted-proxy-secret";
pub const WARPGATE_USER_EMAIL_HEADER: &str = "x-warpgate-username";
const WARPGATE_TICKET_ENV: &str = "OORE_WARPGATE_TICKET";
const MAX_WARPGATE_TICKET_LEN: usize = 1024;

fn env_trimmed(key: &str) -> Option<String> {
    trim_opt(std::env::var(key).ok())
}

fn warpgate_ticket_from_env() -> anyhow::Result<Option<String>> {
    let ticket = env_trimmed(WARPGATE_TICKET_ENV);
    if ticket
        .as_ref()
        .is_some_and(|value| value.len() > MAX_WARPGATE_TICKET_LEN)
    {
        anyhow::bail!(
            "{WARPGATE_TICKET_ENV} must be {MAX_WARPGATE_TICKET_LEN} characters or fewer"
        );
    }
    Ok(ticket)
}

#[derive(Debug, Clone)]
pub struct EffectiveExternalAccessNetworkSettings {
    pub public_url: Option<String>,
    pub artifact_delivery_url: Option<String>,
    pub allowed_origins: Vec<String>,
    pub source: ExternalAccessNetworkSource,
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct EffectiveTrustedProxySettings {
    pub user_email_header: String,
    pub setup_owner_email: Option<String>,
    pub trusted_proxy_cidrs: Vec<String>,
    pub trusted_proxy_networks: Vec<IpNet>,
    pub has_shared_secret: bool,
    pub encrypted_shared_secret: Option<String>,
    pub has_warpgate_ticket: bool,
    pub warpgate_ticket_source: Option<WarpgateTicketSource>,
    pub encrypted_warpgate_ticket: Option<String>,
    pub configured: bool,
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone)]
struct StoredPreferences {
    runtime_mode: RuntimeMode,
    remote_auth_mode: RemoteAuthMode,
    direct_macos_runner_paused: bool,
    mcp_enabled: bool,
    updated_at: Option<i64>,
}

impl Default for StoredPreferences {
    fn default() -> Self {
        Self {
            runtime_mode: RuntimeMode::Local,
            remote_auth_mode: RemoteAuthMode::Oidc,
            direct_macos_runner_paused: false,
            mcp_enabled: false,
            updated_at: None,
        }
    }
}

pub fn default_allowed_origins() -> Vec<String> {
    DEFAULT_ALLOWED_ORIGINS
        .iter()
        .map(|value| (*value).to_string())
        .collect()
}

fn dedupe_preserve_order(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut deduped = Vec::new();
    for value in values {
        if !deduped.contains(&value) {
            deduped.push(value);
        }
    }
    deduped
}

fn normalize_origin_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let origin = parsed.origin().ascii_serialization();
    (origin != "null").then_some(origin)
}

fn parse_allowed_origins_raw(raw: &str) -> Vec<String> {
    dedupe_preserve_order(raw.split([',', '\n']).filter_map(normalize_origin_value))
}

fn with_local_defaults(origins: Vec<String>) -> Vec<String> {
    dedupe_preserve_order(
        origins
            .into_iter()
            .chain(DEFAULT_ALLOWED_ORIGINS.iter().map(|s| (*s).to_string())),
    )
}

fn parse_db_allowed_origins(raw_json: &str) -> Vec<String> {
    let parsed: Vec<String> = serde_json::from_str(raw_json).unwrap_or_default();
    dedupe_preserve_order(
        parsed
            .into_iter()
            .filter_map(|v| normalize_origin_value(&v)),
    )
}

fn parse_db_trusted_proxy_cidrs(raw_json: &str) -> Vec<String> {
    let parsed: Vec<String> = serde_json::from_str(raw_json).unwrap_or_default();
    dedupe_preserve_order(parsed.into_iter().filter_map(|v| trim_opt(Some(v))))
}

pub(crate) fn normalize_header_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return None;
    }
    HeaderName::from_bytes(trimmed.as_bytes())
        .ok()
        .map(|header| header.as_str().to_string())
}

pub(crate) fn normalize_email_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    (!trimmed.is_empty() && trimmed.len() <= 256 && trimmed.contains('@')).then_some(trimmed)
}

fn parse_cidr_list(cidr_strings: &[String]) -> Vec<IpNet> {
    cidr_strings
        .iter()
        .filter_map(|cidr| cidr.parse::<IpNet>().ok())
        .collect()
}

pub(crate) fn normalize_requested_trusted_proxy_cidrs(
    values: Vec<String>,
) -> Result<Vec<String>, ApiFailure> {
    let mut normalized = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cidr = trimmed.parse::<IpNet>().map_err(|_| {
            bad_request(
                "invalid_input",
                format!("invalid trusted proxy CIDR: {trimmed}"),
            )
        })?;
        normalized.push(cidr.to_string());
    }
    Ok(dedupe_preserve_order(normalized))
}

pub async fn load_effective_external_access_network_settings(
    pool: &sqlx::SqlitePool,
) -> anyhow::Result<EffectiveExternalAccessNetworkSettings> {
    let env_public_url = env_trimmed("OORE_PUBLIC_URL");
    let env_artifact_delivery_url = env_trimmed("OORE_ARTIFACT_DELIVERY_URL");
    let row = sqlx::query(
        "SELECT public_url, artifact_delivery_url, allowed_origins_json, updated_at \
         FROM external_access_network_settings WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?;

    if let Some(row) = row {
        let public_url = trim_opt(row.opt::<String>("public_url"));
        let artifact_delivery_url =
            trim_opt(row.opt::<String>("artifact_delivery_url")).or(env_artifact_delivery_url);
        let allowed_origins = row
            .try_get::<String, _>("allowed_origins_json")
            .ok()
            .map_or_default(|value| parse_db_allowed_origins(&value));

        return Ok(EffectiveExternalAccessNetworkSettings {
            public_url,
            artifact_delivery_url,
            allowed_origins: with_local_defaults(allowed_origins),
            source: ExternalAccessNetworkSource::Database,
            updated_at: row.opt::<i64>("updated_at"),
        });
    }

    let env_origins_raw =
        env_trimmed("OORE_CORS_ORIGINS").or_else(|| std::env::var("OORE_CORS_ORIGIN").ok());
    let (allowed_origins, source) = match env_origins_raw {
        Some(raw) => (
            with_local_defaults(parse_allowed_origins_raw(&raw)),
            ExternalAccessNetworkSource::Environment,
        ),
        None => (
            default_allowed_origins(),
            ExternalAccessNetworkSource::Default,
        ),
    };

    Ok(EffectiveExternalAccessNetworkSettings {
        public_url: env_public_url,
        artifact_delivery_url: env_artifact_delivery_url,
        allowed_origins,
        source,
        updated_at: None,
    })
}

pub async fn load_effective_trusted_proxy_settings(
    pool: &sqlx::SqlitePool,
) -> anyhow::Result<EffectiveTrustedProxySettings> {
    let row = sqlx::query(
        "SELECT user_email_header, setup_owner_email, trusted_proxy_cidrs_json, encrypted_shared_secret, encrypted_warpgate_ticket, updated_at \
         FROM trusted_proxy_settings WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?;

    let Some(row) = row else {
        return Ok(EffectiveTrustedProxySettings {
            user_email_header: DEFAULT_TRUSTED_PROXY_EMAIL_HEADER.to_string(),
            setup_owner_email: None,
            trusted_proxy_cidrs: Vec::new(),
            trusted_proxy_networks: Vec::new(),
            has_shared_secret: false,
            encrypted_shared_secret: None,
            has_warpgate_ticket: false,
            warpgate_ticket_source: None,
            encrypted_warpgate_ticket: None,
            configured: false,
            updated_at: None,
        });
    };

    let user_email_header = row
        .opt::<String>("user_email_header")
        .and_then(|value| normalize_header_name(&value))
        .unwrap_or_else(|| DEFAULT_TRUSTED_PROXY_EMAIL_HEADER.to_string());
    let environment_warpgate_ticket = if user_email_header == WARPGATE_USER_EMAIL_HEADER {
        warpgate_ticket_from_env()?
    } else {
        None
    };
    let trusted_proxy_cidrs = row
        .try_get::<String, _>("trusted_proxy_cidrs_json")
        .ok()
        .map_or_default(|value| parse_db_trusted_proxy_cidrs(&value));
    let setup_owner_email = row
        .opt::<String>("setup_owner_email")
        .and_then(|value| normalize_email_value(&value));
    let trusted_proxy_networks = parse_cidr_list(&trusted_proxy_cidrs);
    let encrypted_shared_secret = row.opt::<String>("encrypted_shared_secret");
    let encrypted_warpgate_ticket = row.opt::<String>("encrypted_warpgate_ticket");
    let warpgate_ticket_source = if encrypted_warpgate_ticket.is_some() {
        Some(WarpgateTicketSource::Database)
    } else if environment_warpgate_ticket.is_some() {
        Some(WarpgateTicketSource::Environment)
    } else {
        None
    };

    Ok(EffectiveTrustedProxySettings {
        user_email_header,
        setup_owner_email,
        trusted_proxy_cidrs,
        trusted_proxy_networks,
        has_shared_secret: encrypted_shared_secret.is_some(),
        encrypted_shared_secret,
        has_warpgate_ticket: warpgate_ticket_source.is_some(),
        warpgate_ticket_source,
        encrypted_warpgate_ticket,
        configured: true,
        updated_at: row.opt::<i64>("updated_at"),
    })
}

pub fn validate_external_access_public_url(raw: &str) -> Result<url::Url, &'static str> {
    let parsed = url::Url::parse(raw).map_err(|_| "invalid_url")?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("invalid_url");
    }
    let host = parsed.host_str().unwrap_or_default();
    if host.is_empty() || crate::is_loopback_host(host) {
        return Err("loopback_host");
    }
    if parsed.scheme() != "https" {
        return Err("https_required");
    }
    Ok(parsed)
}

async fn runtime_network_settings(state: &Arc<AppState>) -> EffectiveExternalAccessNetworkSettings {
    EffectiveExternalAccessNetworkSettings {
        public_url: state.public_url.read().await.clone(),
        artifact_delivery_url: None,
        allowed_origins: state.allowed_origins.read().await.clone(),
        source: ExternalAccessNetworkSource::Database,
        updated_at: None,
    }
}

fn network_settings_response(
    settings: EffectiveExternalAccessNetworkSettings,
) -> ExternalAccessNetworkSettingsResponse {
    ExternalAccessNetworkSettingsResponse {
        settings: ExternalAccessNetworkSettings {
            public_url: settings.public_url,
            artifact_delivery_url: settings.artifact_delivery_url,
            allowed_origins: settings.allowed_origins,
            source: settings.source,
            updated_at: settings.updated_at,
        },
    }
}

fn normalize_requested_allowed_origins(values: Vec<String>) -> Result<Vec<String>, ApiFailure> {
    let mut normalized = Vec::with_capacity(values.len());
    for value in values {
        let Some(origin) = normalize_origin_value(&value) else {
            return Err(bad_request(
                "invalid_input",
                format!("invalid allowed origin: {}", value.trim()),
            ));
        };
        normalized.push(origin);
    }
    Ok(with_local_defaults(normalized))
}

async fn load_stored_preferences(pool: &sqlx::SqlitePool) -> anyhow::Result<StoredPreferences> {
    let row = sqlx::query(
        "SELECT runtime_mode, remote_auth_mode, direct_macos_runner_paused, mcp_enabled, updated_at \
         FROM instance_preferences WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?;
    Ok(match row {
        Some(row) => StoredPreferences {
            runtime_mode: row.opt_parsed("runtime_mode").unwrap_or(RuntimeMode::Local),
            remote_auth_mode: row
                .opt_parsed("remote_auth_mode")
                .unwrap_or(RemoteAuthMode::Oidc),
            direct_macos_runner_paused: row
                .try_get::<i32, _>("direct_macos_runner_paused")
                .unwrap_or(0)
                != 0,
            mcp_enabled: row.try_get::<i32, _>("mcp_enabled").unwrap_or(0) != 0,
            updated_at: row.opt::<i64>("updated_at"),
        },
        None => StoredPreferences::default(),
    })
}

pub async fn load_key_storage_mode(_pool: &sqlx::SqlitePool) -> anyhow::Result<KeyStorageMode> {
    Ok(KeyStorageMode::File)
}

pub async fn load_runtime_mode(pool: &sqlx::SqlitePool) -> anyhow::Result<RuntimeMode> {
    Ok(load_stored_preferences(pool).await?.runtime_mode)
}

pub async fn load_remote_auth_mode(pool: &sqlx::SqlitePool) -> anyhow::Result<RemoteAuthMode> {
    Ok(load_stored_preferences(pool).await?.remote_auth_mode)
}

pub async fn load_direct_macos_runner_paused(pool: &sqlx::SqlitePool) -> anyhow::Result<bool> {
    Ok(load_stored_preferences(pool)
        .await?
        .direct_macos_runner_paused)
}

/// Whether an owner turned on the MCP server at `/mcp`. Off when unset.
pub async fn load_mcp_enabled(pool: &sqlx::SqlitePool) -> anyhow::Result<bool> {
    Ok(load_stored_preferences(pool).await?.mcp_enabled)
}

pub async fn load_warpgate_install_ticket(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
) -> anyhow::Result<Option<String>> {
    let prefs = load_stored_preferences(pool).await?;
    if prefs.runtime_mode != RuntimeMode::Remote
        || prefs.remote_auth_mode != RemoteAuthMode::TrustedProxy
    {
        return Ok(None);
    }

    let settings = load_effective_trusted_proxy_settings(pool).await?;
    if settings.user_email_header != WARPGATE_USER_EMAIL_HEADER {
        return Ok(None);
    }

    match settings.warpgate_ticket_source {
        Some(WarpgateTicketSource::Database) => settings
            .encrypted_warpgate_ticket
            .as_deref()
            .map(|encrypted| crypto::decrypt(encrypted, encryption_key))
            .transpose(),
        Some(WarpgateTicketSource::Environment) => warpgate_ticket_from_env(),
        None => Ok(None),
    }
}

fn preferences_response(prefs: StoredPreferences) -> InstancePreferencesResponse {
    InstancePreferencesResponse {
        preferences: InstancePreferences {
            key_storage_mode: KeyStorageMode::File,
            runtime_mode: prefs.runtime_mode,
            remote_auth_mode: prefs.remote_auth_mode,
            direct_macos_runner_paused: prefs.direct_macos_runner_paused,
            mcp_enabled: prefs.mcp_enabled,
            restart_required: false,
            updated_at: prefs.updated_at,
        },
    }
}

fn trusted_proxy_settings_response(
    settings: EffectiveTrustedProxySettings,
) -> TrustedProxySettingsResponse {
    TrustedProxySettingsResponse {
        settings: TrustedProxySettingsPublic {
            user_email_header: settings.user_email_header,
            trusted_proxy_cidrs: settings.trusted_proxy_cidrs,
            has_shared_secret: settings.has_shared_secret,
            has_warpgate_ticket: settings.has_warpgate_ticket,
            warpgate_ticket_source: settings.warpgate_ticket_source,
            updated_at: settings.updated_at,
        },
    }
}

pub fn is_trusted_proxy_peer(peer_ip: IpAddr, settings: &EffectiveTrustedProxySettings) -> bool {
    peer_ip.is_loopback()
        || settings
            .trusted_proxy_networks
            .iter()
            .any(|cidr| cidr.contains(&peer_ip))
}

pub fn verify_trusted_proxy_shared_secret(
    headers: &HeaderMap,
    settings: &EffectiveTrustedProxySettings,
    encryption_key: &[u8],
) -> Result<(), ApiFailure> {
    let Some(encrypted_shared_secret) = settings.encrypted_shared_secret.as_deref() else {
        return Err(api_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "trusted_proxy_config_invalid",
            "Trusted proxy shared secret is not configured",
        ));
    };

    let expected = crypto::decrypt_api(
        encrypted_shared_secret,
        encryption_key,
        "Failed to verify trusted proxy shared secret",
    )?;

    let provided = headers
        .get(TRUSTED_PROXY_SHARED_SECRET_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            unauthorized(
                "trusted_proxy_shared_secret_missing",
                "Trusted proxy shared secret header is missing",
            )
        })?;

    if !constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
        return Err(unauthorized(
            "trusted_proxy_shared_secret_invalid",
            "Trusted proxy shared secret header is invalid",
        ));
    }

    Ok(())
}

pub fn extract_trusted_proxy_email(
    headers: &HeaderMap,
    settings: &EffectiveTrustedProxySettings,
) -> Result<String, ApiFailure> {
    let header_name =
        HeaderName::from_bytes(settings.user_email_header.as_bytes()).map_err(|_| {
            internal_err(
                "trusted_proxy_config_invalid",
                "Trusted proxy email header configuration is invalid",
            )
        })?;

    let raw_identity = headers
        .get(header_name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| {
            unauthorized(
                "trusted_proxy_identity_missing",
                "Trusted proxy identity header is missing. Configure the upstream proxy to forward user identity.",
            )
        })?;

    normalize_email_value(raw_identity).ok_or_else(|| {
        unauthorized(
            "trusted_proxy_identity_invalid",
            "Trusted proxy identity must be an email address. Configure the upstream proxy to forward an email identity.",
        )
    })
}

fn build_external_access_check(
    id: &str,
    label: &str,
    ok: bool,
    message: impl Into<String>,
    failure_code: Option<&str>,
) -> ExternalAccessPreflightCheck {
    ExternalAccessPreflightCheck {
        id: id.to_string(),
        label: label.to_string(),
        ok,
        message: message.into(),
        failure_code: failure_code.map(str::to_string),
    }
}

fn first_preflight_failure_code(result: &ExternalAccessPreflightResponse) -> &str {
    result
        .checks
        .iter()
        .find(|check| !check.ok)
        .and_then(|check| check.failure_code.as_deref())
        .unwrap_or("external_access_preflight_failed")
}

fn preflight_failure_summary(result: &ExternalAccessPreflightResponse) -> Vec<String> {
    result
        .checks
        .iter()
        .filter(|check| !check.ok)
        .map(|check| check.id.clone())
        .collect()
}

async fn evaluate_external_access_preflight(
    state: &Arc<AppState>,
    remote_auth_mode_override: Option<RemoteAuthMode>,
) -> Result<ExternalAccessPreflightResponse, ApiFailure> {
    let setup_state = {
        let store = state.store.lock().await;
        store
            .load()
            .await
            .map_err(map_store_error("Failed to load setup state"))?
            .setup_state
    };
    let remote_auth_mode = match remote_auth_mode_override {
        Some(mode) => mode,
        None => load_remote_auth_mode(&state.db)
            .await
            .map_err(map_store_error("Failed to load External Access auth mode"))?,
    };

    let mut checks = vec![build_external_access_check(
        "setup_ready",
        "Setup state is ready",
        setup_state == SetupState::Ready,
        if setup_state == SetupState::Ready {
            "Setup is complete."
        } else {
            "Complete setup before enabling External Access."
        },
        None,
    )];

    match remote_auth_mode {
        RemoteAuthMode::Oidc => {
            let (ok, msg) = match crate::auth::load_oidc_config_for_setup(state).await {
                Ok(_) => (
                    true,
                    "OIDC configuration is present and valid for runtime auth.".to_string(),
                ),
                Err((_, Json(err))) => (
                    false,
                    format!("OIDC is not ready for External Access: {}", err.error),
                ),
            };
            checks.push(build_external_access_check(
                "oidc_configured",
                "OIDC configuration is valid",
                ok,
                msg,
                None,
            ));
        }
        RemoteAuthMode::TrustedProxy => {
            let proxy_settings = load_effective_trusted_proxy_settings(&state.db)
                .await
                .map_err(map_store_error("Failed to load trusted proxy settings"))?;
            let configured = proxy_settings.configured
                && proxy_settings.has_shared_secret
                && normalize_header_name(&proxy_settings.user_email_header).is_some();
            checks.push(build_external_access_check(
                "trusted_proxy_configured",
                "Trusted proxy settings are configured",
                configured,
                if configured {
                    "Trusted proxy settings are configured for runtime auth."
                } else {
                    "Configure Trusted Proxy settings before enabling External Access."
                },
                (!configured).then_some("external_access_trusted_proxy_not_configured"),
            ));
        }
    }

    let network_settings = runtime_network_settings(state).await;
    let mut parsed_public_url: Option<url::Url> = None;
    let (url_ok, url_msg, url_code) = match network_settings.public_url.as_deref() {
        None => (
            false,
            "Set External Access public URL to a non-loopback HTTPS URL before enabling External Access.",
            Some("external_access_public_url_missing"),
        ),
        Some(raw) => match validate_external_access_public_url(raw) {
            Ok(parsed) => {
                parsed_public_url = Some(parsed);
                (true, "Public URL is HTTPS and non-loopback.", None)
            }
            Err("loopback_host") => (
                false,
                "Public URL must resolve to a non-loopback host for External Access.",
                Some("external_access_public_url_missing"),
            ),
            Err("https_required") => (
                false,
                "Public URL must use https for External Access.",
                Some("external_access_https_required"),
            ),
            Err(_) => (
                false,
                "Public URL must be a valid URL.",
                Some("external_access_public_url_missing"),
            ),
        },
    };
    checks.push(build_external_access_check(
        "public_url_https",
        "Public URL is configured with HTTPS",
        url_ok,
        url_msg,
        url_code,
    ));

    let (origin_ok, origin_msg, origin_code) = match parsed_public_url.as_ref() {
        Some(public_url) => {
            let origin = public_url.origin().ascii_serialization();
            if network_settings.allowed_origins.contains(&origin) {
                (
                    true,
                    "Public origin is present in allowed CORS origins.".to_string(),
                    None,
                )
            } else {
                (
                    false,
                    format!("Add {origin} to allowed origins before enabling External Access."),
                    Some("external_access_origin_not_allowed"),
                )
            }
        }
        None => (
            false,
            "Public URL check must pass before origin allowlist validation can run.".to_string(),
            None,
        ),
    };
    checks.push(build_external_access_check(
        "public_origin_allowed",
        "Public URL origin is allowlisted in CORS",
        origin_ok,
        origin_msg,
        origin_code,
    ));

    if remote_auth_mode == RemoteAuthMode::Oidc {
        let (redir_ok, redir_msg) = match parsed_public_url {
            Some(public_url) => {
                let redirect_uri = format!(
                    "{}/auth/callback",
                    public_url.origin().ascii_serialization()
                );
                match crate::validate_redirect_uri(&redirect_uri, &network_settings.allowed_origins)
                {
                    Ok(()) => (
                        true,
                        "Redirect URI policy is consistent with current origin rules.".to_string(),
                    ),
                    Err((_, Json(err))) => (
                        false,
                        format!("Redirect/origin policy validation failed: {}", err.error),
                    ),
                }
            }
            None => (
                false,
                "Public URL check must pass before redirect/origin consistency can be validated."
                    .to_string(),
            ),
        };
        checks.push(build_external_access_check(
            "redirect_policy_consistent",
            "Redirect policy is consistent with allowed origins",
            redir_ok,
            redir_msg,
            None,
        ));
    }

    let ready = checks.iter().all(|check| check.ok);
    Ok(ExternalAccessPreflightResponse { ready, checks })
}

async fn audit_settings_event(
    pool: &sqlx::SqlitePool,
    user_id: &str,
    action: &str,
    target: &str,
    details: serde_json::Value,
) {
    let serialized = details.to_string();
    crate::store::audit_event(
        pool,
        Some(user_id),
        action,
        "instance_settings",
        Some(target),
        Some(&serialized),
    )
    .await;
}

fn require_owner(auth: &AuthUser, on_err: impl FnOnce() -> ApiFailure) -> Result<(), ApiFailure> {
    if auth.0.role != "owner" {
        return Err(on_err());
    }
    Ok(())
}

async fn require_owner_loopback_if_local(
    pool: &sqlx::SqlitePool,
    auth: &AuthUser,
    peer_addr: SocketAddr,
    headers: &HeaderMap,
    owner_msg: &str,
    loopback_msg: &str,
) -> Result<RuntimeMode, ApiFailure> {
    require_owner(auth, || {
        forbidden("external_access_owner_required", owner_msg)
    })?;
    let runtime_mode = load_runtime_mode(pool)
        .await
        .map_err(map_store_error("Failed to determine runtime mode"))?;
    let effective_ip = crate::effective_client_ip(peer_addr, headers);
    if runtime_mode == RuntimeMode::Local && !effective_ip.is_loopback() {
        return Err(forbidden("external_access_loopback_required", loopback_msg));
    }
    Ok(runtime_mode)
}

fn update_optional_secret(
    requested: Option<String>,
    existing: Option<String>,
    max_len: usize,
    field: &str,
    encryption_key: &[u8],
    persist_err_msg: &'static str,
) -> Result<Option<String>, ApiFailure> {
    match requested {
        Some(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else if trimmed.len() > max_len {
                Err(bad_request(
                    "invalid_input",
                    format!("{field} must be {max_len} characters or fewer"),
                ))
            } else {
                Ok(Some(crypto::encrypt_api(
                    trimmed,
                    encryption_key,
                    persist_err_msg,
                )?))
            }
        }
        None => Ok(existing),
    }
}

fn validate_oidc_issuer_url(raw: &str) -> Result<&str, ApiFailure> {
    let issuer_url = raw.trim();
    if issuer_url.is_empty() || issuer_url.len() > 2048 {
        return Err(bad_request(
            "invalid_input",
            "issuer_url must be between 1 and 2048 characters",
        ));
    }
    if url::Url::parse(issuer_url).is_err() {
        return Err(bad_request(
            "invalid_input",
            "issuer_url is not a valid URL",
        ));
    }
    Ok(issuer_url)
}

async fn reload_storage_backend(state: &Arc<AppState>, public_url: Option<String>) {
    let backend = storage::load_backend(&state.db, &state.encryption_key, public_url).await;
    *state.storage.write().await = backend;
}

pub async fn get_artifact_storage_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<ArtifactStorageSettingsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;
    let cfg = storage::load_effective_config(&state.db, &state.encryption_key)
        .await
        .map_err(map_store_error("Failed to load artifact storage settings"))?;
    Ok(Json(ArtifactStorageSettingsResponse {
        settings: cfg.to_public_settings(),
    }))
}

pub async fn update_artifact_storage_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<UpdateArtifactStorageSettingsRequest>,
) -> ApiResult<ArtifactStorageSettingsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;

    let now = now_unix();
    let provider = req.provider;
    let local_base_dir = trim_opt(req.local_base_dir);
    let s3_bucket = trim_opt(req.s3_bucket);
    let s3_region = trim_opt(req.s3_region).or_else(|| Some("us-east-1".to_string()));
    let s3_endpoint = trim_opt(req.s3_endpoint);
    let access_key_id = trim_opt(req.access_key_id);
    let secret_access_key = trim_opt(req.secret_access_key);

    let existing = sqlx::query(
        "SELECT s3_access_key_encrypted, s3_secret_key_encrypted FROM artifact_storage_settings WHERE id = 1",
    )
    .fetch_optional(&state.db)
    .await
    .map_err(map_store_error("Failed to update artifact storage settings"))?;

    let existing_access_encrypted = existing
        .as_ref()
        .and_then(|row| row.get::<Option<String>, _>("s3_access_key_encrypted"));
    let existing_secret_encrypted = existing
        .as_ref()
        .and_then(|row| row.get::<Option<String>, _>("s3_secret_key_encrypted"));

    let (
        persist_local_base_dir,
        persist_s3_bucket,
        persist_s3_region,
        persist_s3_endpoint,
        persist_access_encrypted,
        persist_secret_encrypted,
    ) = match provider {
        ArtifactStorageProvider::Disabled => (None, None, None, None, None, None),
        ArtifactStorageProvider::Local => {
            let Some(dir) = local_base_dir else {
                return Err(bad_request(
                    "invalid_local_base_dir",
                    "local_base_dir is required when provider is local",
                ));
            };
            if !Path::new(&dir).is_absolute() {
                return Err(bad_request(
                    "invalid_local_base_dir",
                    "local_base_dir must be an absolute path",
                ));
            }
            (Some(dir), None, None, None, None, None)
        }
        ArtifactStorageProvider::S3 | ArtifactStorageProvider::R2 => {
            let Some(bucket) = s3_bucket else {
                return Err(bad_request(
                    "invalid_s3_bucket",
                    "s3_bucket is required for s3/r2 providers",
                ));
            };
            if provider == ArtifactStorageProvider::R2 && s3_endpoint.is_none() {
                return Err(bad_request(
                    "invalid_s3_endpoint",
                    "s3_endpoint is required for r2 provider",
                ));
            }
            let access_encrypted = match access_key_id {
                Some(value) => Some(crypto::encrypt_api(
                    &value,
                    &state.encryption_key,
                    "Failed to encrypt access key",
                )?),
                None => existing_access_encrypted,
            };
            let secret_encrypted = match secret_access_key {
                Some(value) => Some(crypto::encrypt_api(
                    &value,
                    &state.encryption_key,
                    "Failed to encrypt secret key",
                )?),
                None => existing_secret_encrypted,
            };
            if access_encrypted.is_none() || secret_encrypted.is_none() {
                return Err(bad_request(
                    "missing_s3_credentials",
                    "access_key_id and secret_access_key are required for s3/r2 providers",
                ));
            }
            (
                None,
                Some(bucket),
                s3_region,
                s3_endpoint,
                access_encrypted,
                secret_encrypted,
            )
        }
    };

    sqlx::query(
        "INSERT INTO artifact_storage_settings (
            id, provider, local_base_dir, s3_bucket, s3_region, s3_endpoint,
            s3_access_key_encrypted, s3_secret_key_encrypted,
            updated_by, created_at, updated_at
         ) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
         ON CONFLICT(id) DO UPDATE SET
            provider = excluded.provider,
            local_base_dir = excluded.local_base_dir,
            s3_bucket = excluded.s3_bucket,
            s3_region = excluded.s3_region,
            s3_endpoint = excluded.s3_endpoint,
            s3_access_key_encrypted = excluded.s3_access_key_encrypted,
            s3_secret_key_encrypted = excluded.s3_secret_key_encrypted,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at",
    )
    .bind(provider.to_string())
    .bind(persist_local_base_dir)
    .bind(persist_s3_bucket)
    .bind(persist_s3_region)
    .bind(persist_s3_endpoint)
    .bind(persist_access_encrypted)
    .bind(persist_secret_encrypted)
    .bind(&auth.0.user_id)
    .bind(now)
    .execute(&state.db)
    .await
    .map_err(map_store_error(
        "Failed to update artifact storage settings",
    ))?;

    audit_settings_event(
        &state.db,
        &auth.0.user_id,
        "artifact_storage_updated",
        "artifact_storage",
        serde_json::json!({ "provider": provider.to_string() }),
    )
    .await;

    // Hot-reload backend so changes apply without daemon restart.
    let runtime_public_url = state.public_url.read().await.clone();
    reload_storage_backend(&state, runtime_public_url).await;

    let cfg = storage::load_effective_config(&state.db, &state.encryption_key)
        .await
        .map_err(map_store_error(
            "Failed to update artifact storage settings",
        ))?;
    info!(provider = %provider, user_id = %auth.0.user_id, "artifact storage settings updated");
    Ok(Json(ArtifactStorageSettingsResponse {
        settings: cfg.to_public_settings(),
    }))
}

pub async fn get_instance_preferences(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<InstancePreferencesResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;
    let prefs = load_stored_preferences(&state.db)
        .await
        .map_err(map_store_error("Failed to load instance preferences"))?;
    Ok(Json(preferences_response(prefs)))
}

pub async fn get_external_access_network_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<ExternalAccessNetworkSettingsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;
    let settings = load_effective_external_access_network_settings(&state.db)
        .await
        .map_err(map_store_error(
            "Failed to load External Access network settings",
        ))?;
    Ok(Json(network_settings_response(settings)))
}

pub async fn get_external_access_trusted_proxy_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<TrustedProxySettingsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;
    let settings = load_effective_trusted_proxy_settings(&state.db)
        .await
        .map_err(map_store_error("Failed to load trusted proxy settings"))?;
    Ok(Json(trusted_proxy_settings_response(settings)))
}

pub async fn update_external_access_trusted_proxy_settings(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    auth: AuthUser,
    Json(req): Json<UpdateTrustedProxySettingsRequest>,
) -> ApiResult<TrustedProxySettingsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;
    let runtime_mode = require_owner_loopback_if_local(
        &state.db,
        &auth,
        peer_addr,
        &headers,
        "Only the owner can update Trusted Proxy settings",
        "Trusted Proxy settings can only be changed from loopback while in Local Only mode",
    )
    .await?;

    let existing_row = sqlx::query(
        "SELECT encrypted_shared_secret, encrypted_warpgate_ticket FROM trusted_proxy_settings WHERE id = 1",
    )
    .fetch_optional(&state.db)
    .await
    .map_err(map_store_error("Failed to load existing trusted proxy settings"))?;

    let user_email_header = req
        .user_email_header
        .as_deref()
        .and_then(normalize_header_name)
        .unwrap_or_else(|| DEFAULT_TRUSTED_PROXY_EMAIL_HEADER.to_string());
    let trusted_proxy_cidrs = normalize_requested_trusted_proxy_cidrs(req.trusted_proxy_cidrs)?;
    let trusted_proxy_cidrs_json = serde_json::to_string(&trusted_proxy_cidrs)
        .map_err(map_store_error("Failed to persist trusted proxy CIDRs"))?;

    let encrypted_shared_secret = update_optional_secret(
        req.shared_secret,
        existing_row
            .as_ref()
            .and_then(|row| row.opt::<String>("encrypted_shared_secret")),
        1024,
        "shared_secret",
        &state.encryption_key,
        "Failed to persist trusted proxy shared secret",
    )?;

    if runtime_mode == RuntimeMode::Remote
        && load_remote_auth_mode(&state.db)
            .await
            .map_err(map_store_error("Failed to determine remote auth mode"))?
            == RemoteAuthMode::TrustedProxy
        && encrypted_shared_secret.is_none()
    {
        return Err(bad_request(
            "trusted_proxy_shared_secret_required",
            "A shared secret is required while Trusted Proxy authentication is active",
        ));
    }

    let encrypted_warpgate_ticket = update_optional_secret(
        req.warpgate_ticket,
        existing_row
            .as_ref()
            .and_then(|row| row.opt::<String>("encrypted_warpgate_ticket")),
        MAX_WARPGATE_TICKET_LEN,
        "warpgate_ticket",
        &state.encryption_key,
        "Failed to persist Warpgate install ticket",
    )?;

    sqlx::query(
        "INSERT INTO trusted_proxy_settings (id, user_email_header, trusted_proxy_cidrs_json, encrypted_shared_secret, encrypted_warpgate_ticket, updated_by, created_at, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET
            user_email_header = excluded.user_email_header,
            trusted_proxy_cidrs_json = excluded.trusted_proxy_cidrs_json,
            encrypted_shared_secret = excluded.encrypted_shared_secret,
            encrypted_warpgate_ticket = excluded.encrypted_warpgate_ticket,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at",
    )
    .bind(&user_email_header)
    .bind(&trusted_proxy_cidrs_json)
    .bind(&encrypted_shared_secret)
    .bind(&encrypted_warpgate_ticket)
    .bind(&auth.0.user_id)
    .bind(now_unix())
    .execute(&state.db)
    .await
    .map_err(map_store_error("Failed to update trusted proxy settings"))?;

    audit_settings_event(
        &state.db,
        &auth.0.user_id,
        "external_access_trusted_proxy_settings_updated",
        "external_access",
        serde_json::json!({
            "user_email_header": user_email_header,
            "trusted_proxy_cidrs": trusted_proxy_cidrs,
            "has_shared_secret": encrypted_shared_secret.is_some(),
            "has_warpgate_ticket": encrypted_warpgate_ticket.is_some()
                || (user_email_header == WARPGATE_USER_EMAIL_HEADER
                    && warpgate_ticket_from_env().ok().flatten().is_some()),
        }),
    )
    .await;

    let settings = load_effective_trusted_proxy_settings(&state.db)
        .await
        .map_err(map_store_error(
            "Failed to load updated trusted proxy settings",
        ))?;
    state.recovery_capabilities.clear().await;
    Ok(Json(trusted_proxy_settings_response(settings)))
}

pub async fn update_external_access_network_settings(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    auth: AuthUser,
    Json(req): Json<UpdateExternalAccessNetworkSettingsRequest>,
) -> ApiResult<ExternalAccessNetworkSettingsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;
    require_owner_loopback_if_local(
        &state.db,
        &auth,
        peer_addr,
        &headers,
        "Only the owner can update External Access network settings",
        "External Access network settings can only be changed from loopback while in Local Only mode",
    )
    .await?;

    let mut public_url = trim_opt(req.public_url);
    let mut artifact_delivery_url = trim_opt(req.artifact_delivery_url);
    let allowed_origins = normalize_requested_allowed_origins(req.allowed_origins)?;
    if let Some(raw) = public_url.as_ref() {
        let parsed = validate_external_access_public_url(raw).map_err(|reason| match reason {
            "https_required" => bad_request(
                "external_access_https_required",
                "Public URL must use https for External Access",
            ),
            "loopback_host" => bad_request(
                "external_access_public_url_missing",
                "Public URL must resolve to a non-loopback host",
            ),
            _ => bad_request("invalid_input", "Public URL is not valid"),
        })?;
        let public_origin = parsed.origin().ascii_serialization();
        if !allowed_origins.contains(&public_origin) {
            return Err(bad_request(
                "external_access_origin_not_allowed",
                format!("Public URL origin {public_origin} must be included in allowed origins"),
            ));
        }
        public_url = Some(raw.trim_end_matches('/').to_string());
    }

    if let Some(raw) = artifact_delivery_url.as_ref() {
        validate_external_access_public_url(raw).map_err(|reason| match reason {
            "https_required" => bad_request(
                "artifact_delivery_https_required",
                "Artifact delivery URL must use https",
            ),
            "loopback_host" => bad_request(
                "artifact_delivery_public_url_required",
                "Artifact delivery URL must resolve to a non-loopback host",
            ),
            _ => bad_request(
                "artifact_delivery_url_invalid",
                "Artifact delivery URL is not valid",
            ),
        })?;
        artifact_delivery_url = Some(raw.trim_end_matches('/').to_string());
    }

    let now = now_unix();
    let allowed_origins_json = serde_json::to_string(&allowed_origins)
        .map_err(map_store_error("Failed to serialize allowed origins"))?;

    sqlx::query(
        "INSERT INTO external_access_network_settings (id, public_url, artifact_delivery_url, allowed_origins_json, updated_by, created_at, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET
            public_url = excluded.public_url,
            artifact_delivery_url = excluded.artifact_delivery_url,
            allowed_origins_json = excluded.allowed_origins_json,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at",
    )
    .bind(&public_url)
    .bind(&artifact_delivery_url)
    .bind(allowed_origins_json)
    .bind(&auth.0.user_id)
    .bind(now)
    .execute(&state.db)
    .await
    .map_err(map_store_error("Failed to update External Access network settings"))?;

    *state.public_url.write().await = public_url.clone();
    *state.allowed_origins.write().await = allowed_origins.clone();
    state.recovery_capabilities.clear().await;
    // Hot-reload storage backend because local artifact links depend on public_base_url.
    reload_storage_backend(&state, public_url.clone()).await;

    audit_settings_event(
        &state.db,
        &auth.0.user_id,
        "external_access_network_settings_updated",
        "external_access",
        serde_json::json!({
            "public_url": public_url,
            "artifact_delivery_url": artifact_delivery_url,
            "allowed_origins": allowed_origins,
        }),
    )
    .await;

    Ok(Json(network_settings_response(
        EffectiveExternalAccessNetworkSettings {
            public_url,
            artifact_delivery_url,
            allowed_origins,
            source: ExternalAccessNetworkSource::Database,
            updated_at: Some(now),
        },
    )))
}

pub async fn get_external_access_preflight(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<ExternalAccessPreflightResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;
    let result = evaluate_external_access_preflight(&state, None).await?;
    audit_settings_event(
        &state.db,
        &auth.0.user_id,
        "external_access_preflight_checked",
        "external_access",
        serde_json::json!({
            "ready": result.ready,
            "failed_checks": preflight_failure_summary(&result),
        }),
    )
    .await;
    Ok(Json(result))
}

pub async fn get_external_access_oidc(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<GetExternalAccessOidcResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;
    let sf = {
        let store = state.store.lock().await;
        store
            .load()
            .await
            .map_err(map_store_error("Failed to load setup state"))?
    };
    if sf.setup_state != SetupState::Ready {
        return Err(conflict(
            "invalid_state",
            "External Access OIDC settings are only available after setup is ready",
        ));
    }
    let oidc = sf
        .oidc_config
        .ok_or_else(|| not_found("oidc_not_configured", "No OIDC provider is configured"))?;
    Ok(Json(GetExternalAccessOidcResponse {
        issuer_url: oidc.issuer_url,
        client_id: oidc.client_id,
        has_client_secret: oidc.has_client_secret,
        authorization_endpoint: oidc.authorization_endpoint,
        token_endpoint: oidc.token_endpoint,
        userinfo_endpoint: oidc.userinfo_endpoint,
        jwks_uri: oidc.jwks_uri,
        configured_at: oidc.configured_at,
    }))
}

pub async fn test_oidc_connection(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<TestOidcConnectionRequest>,
) -> ApiResult<TestOidcConnectionResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;
    require_owner(&auth, || {
        forbidden(
            "external_access_owner_required",
            "Only the owner can test OIDC connections",
        )
    })?;
    let issuer_url = validate_oidc_issuer_url(&req.issuer_url)?;
    let discovered = crate::oidc::discover_provider(issuer_url)
        .await
        .map_err(log_bad_request(
            "oidc_discovery_failed",
            "Failed to discover OIDC provider",
        ))?;
    Ok(Json(TestOidcConnectionResponse {
        success: true,
        discovered_issuer: discovered.issuer,
        authorization_endpoint: discovered.authorization_endpoint,
        token_endpoint: discovered.token_endpoint,
        userinfo_endpoint: discovered.userinfo_endpoint,
        jwks_uri: discovered.jwks_uri,
        scopes_supported: discovered.scopes_supported,
    }))
}

pub async fn configure_external_access_oidc(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<ConfigureExternalAccessOidcRequest>,
) -> ApiResult<ConfigureExternalAccessOidcResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;
    require_owner(&auth, || {
        forbidden(
            "external_access_owner_required",
            "Only the owner can configure External Access OIDC settings",
        )
    })?;

    let issuer_url = validate_oidc_issuer_url(&req.issuer_url)?;
    let client_id = req.client_id.trim();
    if client_id.is_empty() || client_id.len() > 256 {
        return Err(bad_request(
            "invalid_input",
            "client_id must be between 1 and 256 characters",
        ));
    }
    let client_secret = trim_opt(req.client_secret);
    if client_secret.as_ref().is_some_and(|s| s.len() > 1024) {
        return Err(bad_request(
            "invalid_input",
            "client_secret must be 1024 characters or fewer",
        ));
    }

    let now = now_unix();
    let discovered = crate::oidc::discover_provider(issuer_url)
        .await
        .map_err(log_bad_request(
            "oidc_discovery_failed",
            "Failed to discover OIDC provider",
        ))?;

    let has_client_secret;
    {
        let store = state.store.lock().await;
        let mut sf = store
            .load()
            .await
            .map_err(map_store_error("Failed to load setup state"))?;

        if sf.setup_state != SetupState::Ready {
            return Err(conflict(
                "invalid_state",
                "External Access OIDC can only be configured after setup is ready",
            ));
        }

        let credential_identity_changed = sf.oidc_config.as_ref().is_some_and(|current| {
            current.issuer_url != discovered.issuer || current.client_id != client_id
        });
        if credential_identity_changed && client_secret.is_none() && sf.oidc_secret.is_some() {
            return Err(bad_request(
                "oidc_secret_reentry_required",
                "Re-enter the OIDC client secret when changing issuer or client ID",
            ));
        }

        // Update secret: if provided, encrypt and store; if omitted, preserve existing
        if let Some(secret) = client_secret {
            let encrypted = crypto::encrypt_api(
                &secret,
                &state.encryption_key,
                "Failed to encrypt OIDC client secret",
            )?;
            sf.oidc_secret = Some(OidcSecretRecord {
                encrypted_client_secret: encrypted,
                stored_at: now,
            });
        }
        has_client_secret = sf.oidc_secret.is_some();

        sf.oidc_config = Some(OidcConfigRecord {
            issuer_url: discovered.issuer.clone(),
            client_id: client_id.to_string(),
            has_client_secret,
            authorization_endpoint: discovered.authorization_endpoint,
            token_endpoint: discovered.token_endpoint,
            userinfo_endpoint: discovered.userinfo_endpoint,
            jwks_uri: discovered.jwks_uri,
            configured_at: now,
        });
        sf.updated_at = now;
        store
            .save(&sf)
            .await
            .map_err(map_store_error("Failed to update OIDC configuration"))?;
    }

    // Clear pending OIDC auth entries — any in-flight auth flows are now invalid
    // because the provider config just changed.
    state.pending_auth.lock().await.clear();
    state.recovery_capabilities.clear().await;

    audit_settings_event(
        &state.db,
        &auth.0.user_id,
        "external_access_oidc_configured",
        "external_access",
        serde_json::json!({
            "issuer_url": discovered.issuer,
            "has_client_secret": has_client_secret,
        }),
    )
    .await;

    Ok(Json(ConfigureExternalAccessOidcResponse {
        discovered_issuer: discovered.issuer,
        has_client_secret,
        configured_at: now,
    }))
}

pub async fn update_instance_preferences(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<UpdateInstancePreferencesRequest>,
) -> ApiResult<InstancePreferencesResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;

    let now = now_unix();
    if req.key_storage_mode != KeyStorageMode::File {
        return Err(bad_request(
            "unsupported_key_storage_mode",
            "Keychain mode is disabled in this release. Use file mode.",
        ));
    }

    let existing = load_stored_preferences(&state.db)
        .await
        .map_err(map_store_error("Failed to update instance preferences"))?;

    let runtime_mode = req.runtime_mode.unwrap_or(existing.runtime_mode);
    let remote_auth_mode = req.remote_auth_mode.unwrap_or(existing.remote_auth_mode);
    let direct_macos_runner_paused = req
        .direct_macos_runner_paused
        .unwrap_or(existing.direct_macos_runner_paused);
    let runtime_mode_changed = runtime_mode != existing.runtime_mode;
    let remote_auth_mode_changed = remote_auth_mode != existing.remote_auth_mode;
    let direct_macos_runner_policy_changed =
        direct_macos_runner_paused != existing.direct_macos_runner_paused;
    let auth_policy_changed = runtime_mode_changed || remote_auth_mode_changed;
    let mcp_enabled_changed = req
        .mcp_enabled
        .is_some_and(|enabled| enabled != existing.mcp_enabled);

    if mcp_enabled_changed {
        require_owner(&auth, || {
            forbidden(
                "mcp_owner_required",
                "Only the owner can turn the MCP server on or off",
            )
        })?;
    }
    if auth_policy_changed {
        require_owner(&auth, || {
            forbidden(
                "external_access_owner_required",
                "Only the owner can change External Access authentication settings",
            )
        })?;
    }

    let mut preflight_result: Option<ExternalAccessPreflightResponse> = None;
    if runtime_mode == RuntimeMode::Remote && auth_policy_changed {
        let result = evaluate_external_access_preflight(&state, Some(remote_auth_mode)).await?;
        let failed_checks = preflight_failure_summary(&result);
        audit_settings_event(
            &state.db,
            &auth.0.user_id,
            "external_access_preflight_checked",
            "external_access",
            serde_json::json!({
                "ready": result.ready,
                "failed_checks": failed_checks,
                "remote_auth_mode": remote_auth_mode.to_string(),
            }),
        )
        .await;

        if !result.ready {
            audit_settings_event(
                &state.db,
                &auth.0.user_id,
                "external_access_enable_blocked",
                "external_access",
                serde_json::json!({ "failed_checks": failed_checks }),
            )
            .await;
            let message = result
                .checks
                .iter()
                .find(|check| !check.ok)
                .map(|check| check.message.clone())
                .unwrap_or_else(|| {
                    "External Access cannot be enabled until all required checks pass.".to_string()
                });
            return Err(bad_request(first_preflight_failure_code(&result), message));
        }
        preflight_result = Some(result);
    }

    // File mode is the only supported mode in this release. The runtime key was
    // already loaded from (or created in) file storage during daemon startup, so
    // updating unrelated preferences must not rewrite it through a global path.
    let active_source = crypto::KeySource::LegacyFile;

    let persistence_result = sqlx::query(
        "INSERT INTO instance_preferences (id, key_storage_mode, runtime_mode, remote_auth_mode, direct_macos_runner_paused, updated_by, created_at, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET
            key_storage_mode = excluded.key_storage_mode,
            runtime_mode = CASE WHEN ?7 THEN excluded.runtime_mode ELSE instance_preferences.runtime_mode END,
            remote_auth_mode = CASE WHEN ?8 THEN excluded.remote_auth_mode ELSE instance_preferences.remote_auth_mode END,
            direct_macos_runner_paused = CASE WHEN ?9 THEN excluded.direct_macos_runner_paused ELSE instance_preferences.direct_macos_runner_paused END,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at
         WHERE (NOT ?7 OR instance_preferences.runtime_mode = ?10)
           AND (NOT ?8 OR instance_preferences.remote_auth_mode = ?11)
           AND (NOT ?9 OR instance_preferences.direct_macos_runner_paused = ?12)",
    )
    .bind(KeyStorageMode::File.to_string())
    .bind(runtime_mode.to_string())
    .bind(remote_auth_mode.to_string())
    .bind(direct_macos_runner_paused)
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(req.runtime_mode.is_some())
    .bind(req.remote_auth_mode.is_some())
    .bind(req.direct_macos_runner_paused.is_some())
    .bind(existing.runtime_mode.to_string())
    .bind(existing.remote_auth_mode.to_string())
    .bind(existing.direct_macos_runner_paused)
    .execute(&state.db)
    .await
    .map_err(map_store_error("Failed to update instance preferences"))?;
    if persistence_result.rows_affected() != 1 {
        return Err(conflict(
            "preferences_changed",
            "Instance preferences changed while you were saving. Review the current settings and try again.",
        ));
    }

    if let Some(enabled) = req.mcp_enabled.filter(|_| mcp_enabled_changed) {
        sqlx::query("UPDATE instance_preferences SET mcp_enabled = ?1 WHERE id = 1")
            .bind(enabled)
            .execute(&state.db)
            .await
            .map_err(map_store_error("Failed to update instance preferences"))?;
        audit_settings_event(
            &state.db,
            &auth.0.user_id,
            if enabled {
                "mcp_enabled"
            } else {
                "mcp_disabled"
            },
            "mcp",
            serde_json::json!({ "mcp_enabled": enabled }),
        )
        .await;
    }

    let mut persisted = load_stored_preferences(&state.db)
        .await
        .map_err(map_store_error(
            "Failed to load updated instance preferences",
        ))?;
    persisted.updated_at = Some(now);

    let mut details_value = serde_json::json!({
        "key_storage_mode": KeyStorageMode::File.to_string(),
        "runtime_mode": persisted.runtime_mode.to_string(),
        "remote_auth_mode": persisted.remote_auth_mode.to_string(),
        "direct_macos_runner_paused": persisted.direct_macos_runner_paused,
        "active_key_source": active_source.as_str(),
    });
    if let Some(result) = preflight_result.as_ref() {
        details_value["external_access_preflight_ready"] = serde_json::json!(result.ready);
    }
    audit_settings_event(
        &state.db,
        &auth.0.user_id,
        "instance_preferences_updated",
        "preferences",
        details_value,
    )
    .await;

    if direct_macos_runner_policy_changed {
        audit_settings_event(
            &state.db,
            &auth.0.user_id,
            "direct_macos_runner_pause_updated",
            "direct_macos_runner",
            serde_json::json!({
                "previous_direct_macos_runner_paused": existing.direct_macos_runner_paused,
                "direct_macos_runner_paused": direct_macos_runner_paused,
                "updated_by": auth.0.email,
            }),
        )
        .await;
    }

    if auth_policy_changed {
        state.recovery_capabilities.clear().await;
        let revoked_sessions =
            state
                .sessions
                .revoke_all_sessions()
                .await
                .map_err(log_internal_err(
                    "session_error",
                    "Failed to revoke sessions after auth policy change",
                ))?;

        let change_details = serde_json::json!({
            "from_mode": existing.runtime_mode.to_string(),
            "to_mode": runtime_mode.to_string(),
            "from_remote_auth_mode": existing.remote_auth_mode.to_string(),
            "to_remote_auth_mode": remote_auth_mode.to_string(),
            "revoked_sessions": revoked_sessions,
        });
        if runtime_mode_changed {
            audit_settings_event(
                &state.db,
                &auth.0.user_id,
                "runtime_mode_changed",
                "preferences",
                change_details.clone(),
            )
            .await;
        }
        if remote_auth_mode_changed {
            audit_settings_event(
                &state.db,
                &auth.0.user_id,
                "remote_auth_mode_changed",
                "preferences",
                change_details.clone(),
            )
            .await;
        }
        if runtime_mode == RuntimeMode::Remote {
            audit_settings_event(
                &state.db,
                &auth.0.user_id,
                "external_access_enabled",
                "external_access",
                change_details,
            )
            .await;
        }

        info!(
            mode = %KeyStorageMode::File,
            from_mode = %existing.runtime_mode,
            to_mode = %runtime_mode,
            from_remote_auth_mode = %existing.remote_auth_mode,
            to_remote_auth_mode = %remote_auth_mode,
            source = %active_source.as_str(),
            revoked_sessions,
            user_id = %auth.0.user_id,
            "instance preferences updated and sessions revoked after auth policy change"
        );
    } else {
        info!(
            mode = %KeyStorageMode::File,
            runtime_mode = %runtime_mode,
            remote_auth_mode = %remote_auth_mode,
            source = %active_source.as_str(),
            user_id = %auth.0.user_id,
            "instance preferences updated"
        );
    }

    Ok(Json(preferences_response(persisted)))
}
