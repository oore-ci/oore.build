use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header::SET_COOKIE};
use axum::response::{Html, IntoResponse, Redirect, Response};
use oore_contract::{
    GitHubAppCompleteRequest, GitHubAppCompleteResponse, GitHubAppStartRequest,
    GitHubAppStartResponse, Integration, IntegrationInstallation, SyncInstallationsRequest,
    SyncInstallationsResponse,
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::crypto;
use crate::extractors::AuthUser;
use crate::rbac::check_permission;
use crate::token::hash_token;
use crate::util::{
    ApiFailure, ApiResult, bad_gateway, bad_request, conflict, log_bad_gateway, log_internal_err,
    map_store_error, now_unix,
};

/// Maximum age (seconds) for a GitHub OAuth state token.
const STATE_MAX_AGE_SECS: i64 = 600; // 10 minutes
/// Maximum age (seconds) for GitHub install-callback browser cookie.
const INSTALL_STATE_MAX_AGE_SECS: i64 = 1800; // 30 minutes
pub(crate) const GITHUB_API_BASE_URL: &str = "https://api.github.com";
const GITHUB_PAGE_SIZE: usize = 100;
const INSTALL_COOKIE_NAME: &str = "oore_gh_install_state";

type PendingStates = tokio::sync::Mutex<HashMap<String, i64>>;

// ponytail: process-local state fails closed across daemon restarts; persist it if
// callback continuity across restarts becomes a product requirement.
static PENDING_OAUTH_STATES: OnceLock<PendingStates> = OnceLock::new();
static PENDING_INSTALL_STATES: OnceLock<PendingStates> = OnceLock::new();

fn pending_oauth_states() -> &'static PendingStates {
    PENDING_OAUTH_STATES.get_or_init(Default::default)
}

fn pending_install_states() -> &'static PendingStates {
    PENDING_INSTALL_STATES.get_or_init(Default::default)
}

async fn register_pending_state(store: &PendingStates, token: &str, max_age_secs: i64) {
    let now = now_unix();
    let mut pending = store.lock().await;
    pending.retain(|_, expires_at| *expires_at >= now);
    pending.insert(callback_state_hash(token), now + max_age_secs);
}

async fn consume_pending_state(store: &PendingStates, token: &str) -> bool {
    let now = now_unix();
    let mut pending = store.lock().await;
    pending.retain(|_, expires_at| *expires_at >= now);
    pending.remove(&callback_state_hash(token)).is_some()
}

fn callback_state_hash(token: &str) -> String {
    hash_token(urlencoding::decode(token).as_deref().unwrap_or(token))
}

async fn current_integration_writer(
    state: &AppState,
    pool: &sqlx::SqlitePool,
    user_id: &str,
) -> Option<String> {
    let row = sqlx::query("SELECT email, role FROM users WHERE id = ?1 AND status = 'active'")
        .bind(user_id)
        .fetch_optional(pool)
        .await
        .ok()??;
    let role: String = row.get("role");
    check_permission(&state.enforcer, &role, "integrations", "write")
        .await
        .ok()?;
    Some(row.get("email"))
}

async fn require_github_write(
    state: &AppState,
    auth: &AuthUser,
) -> Result<sqlx::SqlitePool, ApiFailure> {
    check_permission(&state.enforcer, &auth.0.role, "integrations", "write").await?;
    let pool = state.db.clone();
    require_remote_mode(&pool).await?;
    Ok(pool)
}

fn err_html(title: &str, message: &str) -> Response {
    Html(error_page(title, message)).into_response()
}

fn remote_mode_required_html() -> Response {
    err_html(
        "Remote mode required",
        "GitHub integration setup is available only when remote mode is enabled.",
    )
}

fn github_request(builder: reqwest::RequestBuilder, auth: Option<&str>) -> reqwest::RequestBuilder {
    let req = builder
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "oore-ci");
    match auth {
        Some(auth) => req.header("Authorization", auth),
        None => req,
    }
}

pub(crate) fn preferred_frontend_origin(
    allowed_origins: &[String],
    public_url: Option<&str>,
) -> String {
    let public_origin = public_url
        .and_then(|raw| url::Url::parse(raw).ok())
        .map(|parsed| parsed.origin().ascii_serialization());
    let is_non_default = |origin: &&String| {
        !crate::instance_settings::DEFAULT_ALLOWED_ORIGINS.contains(&origin.as_str())
    };

    // Prefer an origin that isn't one of the local defaults and (when present)
    // isn't the daemon's own public_url origin. This avoids redirecting users to
    // the daemon origin when multiple External Access origins are configured.
    allowed_origins
        .iter()
        .find(|o| is_non_default(o) && public_origin.as_deref() != Some(o.as_str()))
        .or_else(|| allowed_origins.iter().find(is_non_default))
        .or_else(|| allowed_origins.first())
        .cloned()
        .unwrap_or_else(|| "http://localhost:3000".to_string())
}

fn cookie_secure_enabled(default_secure: bool) -> bool {
    let Ok(raw) = std::env::var("OORE_COOKIE_SECURE") else {
        return default_secure;
    };
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => true,
        "0" | "false" | "no" | "off" => false,
        _ => {
            warn!(
                value = raw.trim(),
                "invalid OORE_COOKIE_SECURE value; using default behavior"
            );
            default_secure
        }
    }
}

fn install_state_cookie(value: &str, max_age: i64, secure: bool) -> String {
    let secure_attr = if secure { "; Secure" } else { "" };
    format!(
        "{INSTALL_COOKIE_NAME}={value}; Max-Age={max_age}; Path=/v1/integrations/github/installed; HttpOnly; SameSite=Lax{secure_attr}"
    )
}

// ── State token ──────────────────────────────────────────────────

/// Encrypted payload stored in the `state` query parameter.
#[derive(Debug, Serialize, Deserialize)]
struct GitHubOAuthState {
    user_id: String,
    user_email: String,
    webhook_url: String,
    redirect_url: String,
    created_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct GitHubInstallState {
    integration_id: String,
    user_id: String,
    created_at: i64,
}

/// Encrypt a state payload into a URL-safe token.
fn seal_token<T: Serialize>(value: &T, key: &[u8]) -> Result<String, anyhow::Error> {
    let encrypted = crypto::encrypt(&serde_json::to_string(value)?, key)?;
    // base64 is not URL-safe — use percent-encoding
    Ok(urlencoding::encode(&encrypted).into_owned())
}

/// Decrypt and validate an expiring state token.
fn open_token<T: serde::de::DeserializeOwned>(
    token: &str,
    key: &[u8],
    max_age_secs: i64,
    created_at: impl FnOnce(&T) -> i64,
    expired_msg: &'static str,
) -> Result<T, String> {
    let decoded = urlencoding::decode(token).map_err(|e| format!("url decode: {e}"))?;
    let json = crypto::decrypt(&decoded, key).map_err(|e| format!("decrypt: {e}"))?;
    let state: T = serde_json::from_str(&json).map_err(|e| format!("parse: {e}"))?;
    if now_unix() - created_at(&state) > max_age_secs {
        return Err(expired_msg.into());
    }
    Ok(state)
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get("cookie")?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|pair| {
            let (key, val) = pair.trim().split_once('=')?;
            let val = val.trim();
            (key.trim() == name && !val.is_empty()).then(|| val.to_string())
        })
}

fn set_cookie_headers(resp: &mut Response, cookie: &str) {
    if let Ok(value) = HeaderValue::from_str(cookie) {
        resp.headers_mut().append(SET_COOKIE, value);
    }
}

// ── Manifest ─────────────────────────────────────────────────────

/// Build the GitHub App manifest JSON.
fn build_manifest(webhook_url: &str, callback_url: &str, setup_url: &str) -> serde_json::Value {
    serde_json::json!({
        "name": "oore-ci",
        "url": "https://oore.build",
        "hook_attributes": { "url": webhook_url, "active": true },
        "redirect_url": callback_url,
        "setup_url": setup_url,
        "setup_on_update": true,
        "public": false,
        "default_permissions": {
            "contents": "read",
            "metadata": "read",
            "pull_requests": "write",
            "statuses": "write",
            "checks": "write"
        },
        "default_events": ["push", "pull_request", "check_run", "check_suite"]
    })
}

/// Derive the backend base URL from the webhook URL.
/// e.g. `https://example.com/v1/webhooks/github` → `https://example.com`
fn base_url_from_webhook(webhook_url: &str) -> String {
    webhook_url
        .trim_end_matches("/v1/webhooks/github")
        .trim_end_matches('/')
        .to_string()
}

// ── Step 1: POST /v1/integrations/github/start ───────────────────

/// `POST /v1/integrations/github/start`
///
/// Creates an encrypted state token and returns a `create_url` that the
/// frontend should navigate the browser to.
pub async fn github_start(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<GitHubAppStartRequest>,
) -> ApiResult<GitHubAppStartResponse> {
    require_github_write(&state, &auth).await?;

    if req.webhook_url.is_empty() {
        return Err(bad_request("invalid_input", "webhook_url is required"));
    }
    if url::Url::parse(&req.webhook_url).is_err() {
        return Err(bad_request(
            "invalid_input",
            "webhook_url is not a valid URL",
        ));
    }
    if req.redirect_url.is_empty() {
        return Err(bad_request("invalid_input", "redirect_url is required"));
    }
    let allowed_origins = state.allowed_origins.read().await.clone();
    validate_redirect_origin(&req.redirect_url, &allowed_origins)?;

    let oauth_state = GitHubOAuthState {
        user_id: auth.0.user_id.clone(),
        user_email: auth.0.email.clone(),
        webhook_url: req.webhook_url.clone(),
        redirect_url: req.redirect_url,
        created_at: now_unix(),
    };

    let token = seal_token(&oauth_state, &state.encryption_key).map_err(log_internal_err(
        "encryption_error",
        "Failed to create state token",
    ))?;
    register_pending_state(pending_oauth_states(), &token, STATE_MAX_AGE_SECS).await;

    let base_url = base_url_from_webhook(&req.webhook_url);
    Ok(Json(GitHubAppStartResponse {
        create_url: format!("{base_url}/v1/integrations/github/create?state={token}"),
    }))
}

// ── Step 2: GET /v1/integrations/github/create ───────────────────

#[derive(Deserialize)]
pub struct CreatePageQuery {
    state: String,
}

/// `GET /v1/integrations/github/create?state=...`
///
/// Serves an HTML page with a hidden form that auto-POSTs the manifest
/// to GitHub's "new app from manifest" page. No auth middleware — the
/// encrypted state token provides authentication.
pub async fn github_create_page(
    State(state): State<Arc<AppState>>,
    Query(params): Query<CreatePageQuery>,
) -> Response {
    if require_remote_mode(&state.db).await.is_err() {
        return remote_mode_required_html();
    }

    let oauth_state: GitHubOAuthState = match open_token(
        &params.state,
        &state.encryption_key,
        STATE_MAX_AGE_SECS,
        |s: &GitHubOAuthState| s.created_at,
        "state token expired",
    ) {
        Ok(s) => s,
        Err(e) => {
            warn!(error = %e, "invalid github create state token");
            return err_html("Invalid or expired link", "Please go back and try again.");
        }
    };

    let base_url = base_url_from_webhook(&oauth_state.webhook_url);
    let callback_url = format!("{base_url}/v1/integrations/github/callback");
    let setup_url = format!("{base_url}/v1/integrations/github/installed");
    let manifest_json =
        build_manifest(&oauth_state.webhook_url, &callback_url, &setup_url).to_string();

    let html = render_redirect_page(
        "Creating GitHub App...",
        "",
        "",
        &format!(
            r##"  <div class="container">
    <div class="spinner"></div>
    <p>Redirecting to GitHub...</p>
  </div>
  <form id="manifest-form" action="https://github.com/settings/apps/new?state={state}" method="post" style="display:none">
    <input type="hidden" name="manifest" value="{manifest_escaped}">
  </form>
  <script>document.getElementById('manifest-form').submit();</script>"##,
            state = urlencoding::encode(&params.state),
            manifest_escaped = html_escape(&manifest_json),
        ),
    );

    Html(html).into_response()
}

fn render_redirect_page(title: &str, extra_head: &str, extra_css: &str, body: &str) -> String {
    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
{extra_head}  <link rel="icon" href="{favicon}">
  <link rel="apple-touch-icon" href="{favicon}">
  <meta name="theme-color" content="#2457c5">
  <title>{title}</title>
  <style>
    body {{
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex; align-items: center; justify-content: center;
      min-height: 100vh; margin: 0; background: #0a0a0a; color: #fafafa;
    }}
    .container {{ text-align: center; }}
    .spinner {{
      width: 32px; height: 32px; border: 3px solid #333;
      border-top-color: #fafafa; border-radius: 50%;
      animation: spin 0.8s linear infinite; margin: 0 auto 16px;
    }}
    @keyframes spin {{ to {{ transform: rotate(360deg); }} }}
{extra_css}  </style>
</head>
<body>
{body}
</body>
</html>"##,
        favicon = favicon_data_uri(),
    )
}

// ── Step 3: GET /v1/integrations/github/callback ─────────────────

#[derive(Deserialize)]
pub struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
}

/// `GET /v1/integrations/github/callback?code=...&state=...`
///
/// GitHub redirects here after the user creates the app. Exchanges the
/// code for credentials, stores them, and redirects back to the frontend.
pub async fn github_callback(
    State(state): State<Arc<AppState>>,
    Query(params): Query<CallbackQuery>,
) -> Response {
    let pool = state.db.clone();
    if require_remote_mode(&pool).await.is_err() {
        return remote_mode_required_html();
    }

    let Some(code) = params.code.filter(|c| !c.is_empty()) else {
        return err_html(
            "Missing code",
            "GitHub did not provide a code. Please try again.",
        );
    };
    let Some(state_token) = params.state.filter(|s| !s.is_empty()) else {
        return err_html(
            "Missing state",
            "State parameter is missing. Please try again.",
        );
    };

    let oauth_state = match open_token(
        &state_token,
        &state.encryption_key,
        STATE_MAX_AGE_SECS,
        |s: &GitHubOAuthState| s.created_at,
        "state token expired",
    ) {
        Ok(s) => s,
        Err(e) => {
            warn!(error = %e, "invalid github callback state token");
            return err_html(
                "Invalid or expired link",
                "The setup link has expired. Please go back and start again.",
            );
        }
    };
    if !consume_pending_state(pending_oauth_states(), &state_token).await {
        warn!("replayed or unissued github callback state token");
        return err_html(
            "Invalid or expired link",
            "The setup link has expired. Please go back and start again.",
        );
    }
    let Some(current_user_email) =
        current_integration_writer(&state, &pool, &oauth_state.user_id).await
    else {
        warn!(user_id = %oauth_state.user_id, "github callback initiator is no longer authorized");
        return err_html(
            "Authorization expired",
            "The user who started this setup is no longer authorized. Please start again.",
        );
    };
    let allowed_origins = state.allowed_origins.read().await.clone();
    if validate_redirect_origin(&oauth_state.redirect_url, &allowed_origins).is_err() {
        warn!(
            redirect_url = %oauth_state.redirect_url,
            "github callback redirect_url does not match configured origins"
        );
        return err_html(
            "Invalid redirect",
            "The redirect URL does not match configured frontend origins.",
        );
    }
    let cookie_secure = cookie_secure_enabled(
        base_url_from_webhook(&oauth_state.webhook_url).starts_with("https://"),
    );

    match exchange_and_store(&state, &code, &oauth_state.user_id, &current_user_email).await {
        Ok(integration) => {
            info!(
                integration_id = %integration.id,
                display_name = ?integration.display_name,
                "GitHub App created via callback"
            );

            let install_state = GitHubInstallState {
                integration_id: integration.id.clone(),
                user_id: oauth_state.user_id.clone(),
                created_at: now_unix(),
            };
            let sealed_install_state = match seal_token(&install_state, &state.encryption_key) {
                Ok(token) => {
                    register_pending_state(
                        pending_install_states(),
                        &token,
                        INSTALL_STATE_MAX_AGE_SECS,
                    )
                    .await;
                    Some(token)
                }
                Err(error) => {
                    warn!(%error, "failed to seal github install state");
                    None
                }
            };

            // Redirect to GitHub install page when slug is present, else back to frontend.
            let target_url = if let Some(ref slug) = integration.app_slug {
                format!("https://github.com/apps/{slug}/installations/new")
            } else {
                let sep = if oauth_state.redirect_url.contains('?') {
                    "&"
                } else {
                    "?"
                };
                format!(
                    "{}{sep}github=success&integration_id={}",
                    oauth_state.redirect_url, integration.id
                )
            };
            let mut resp = Redirect::to(&target_url).into_response();
            if let Some(token) = sealed_install_state {
                set_cookie_headers(
                    &mut resp,
                    &install_state_cookie(&token, INSTALL_STATE_MAX_AGE_SECS, cookie_secure),
                );
            }
            resp
        }
        Err(msg) => {
            error!(error = %msg, "GitHub callback exchange failed");
            err_html(
                "Setup failed",
                &format!("Failed to complete GitHub App setup: {msg}. Please try again."),
            )
        }
    }
}

// ── Step 4: GET /v1/integrations/github/installed ─────────────────

#[derive(Deserialize)]
pub struct InstalledQuery {
    installation_id: Option<i64>,
    setup_action: Option<String>,
}

/// `GET /v1/integrations/github/installed?installation_id=...&setup_action=...`
///
/// GitHub redirects here after a user installs the GitHub App on their org/account.
/// This endpoint is unauthenticated (browser redirect from GitHub). It serves a
/// simple HTML page that auto-redirects to the frontend integration detail page.
pub async fn github_installed(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(params): Query<InstalledQuery>,
) -> Response {
    info!(
        installation_id = ?params.installation_id,
        setup_action = ?params.setup_action,
        "GitHub App installation callback"
    );

    let install_state = match cookie_value(&headers, INSTALL_COOKIE_NAME) {
        Some(token) => match open_token(
            &token,
            &state.encryption_key,
            INSTALL_STATE_MAX_AGE_SECS,
            |s: &GitHubInstallState| s.created_at,
            "install state token expired",
        ) {
            Ok(s) if consume_pending_state(pending_install_states(), &token).await => Some(s),
            _ => {
                warn!("invalid, expired, or replayed github install callback state");
                None
            }
        },
        None => None,
    };

    let pool = state.db.clone();
    let integration_id = match install_state {
        Some(install_state)
            if current_integration_writer(&state, &pool, &install_state.user_id)
                .await
                .is_some() =>
        {
            Some(install_state.integration_id)
        }
        Some(install_state) => {
            warn!(user_id = %install_state.user_id, "github install callback initiator is no longer authorized");
            None
        }
        None => None,
    };

    if require_remote_mode(&pool).await.is_err() {
        return remote_mode_required_html();
    }

    // Auto-sync installations and repos so the detail page shows fresh data
    if let Some(ref id) = integration_id {
        match perform_sync(&pool, &state.encryption_key, id).await {
            Ok(installations) => info!(
                integration_id = %id,
                count = installations.len(),
                "auto-synced on install callback"
            ),
            Err(e) => warn!(error = %e, "auto-sync failed on install callback"),
        }
    }

    let allowed_origins = state.allowed_origins.read().await.clone();
    let public_url = state.public_url.read().await.clone();
    let frontend_base = preferred_frontend_origin(&allowed_origins, public_url.as_deref());

    let redirect_target = match integration_id {
        Some(ref id) => format!("{frontend_base}/settings/integrations/{id}?installed=true"),
        None => format!("{frontend_base}/settings/integrations?github=success"),
    };

    let redirect_url = html_escape(&redirect_target);
    let html = render_redirect_page(
        "GitHub App Installed",
        &format!("  <meta http-equiv=\"refresh\" content=\"2;url={redirect_url}\">\n"),
        "    a { color: #fbbf24; }\n",
        &format!(
            r##"  <div class="container">
    <div class="spinner"></div>
    <p>GitHub App installed successfully!</p>
    <p style="color: #a1a1a1; font-size: 0.875rem;">Syncing and redirecting to Oore...</p>
    <p style="font-size: 0.75rem; margin-top: 16px;">
      <a href="{redirect_url}">Click here if not redirected</a>
    </p>
  </div>"##,
        ),
    );

    let mut resp = Html(html).into_response();
    let cookie_secure = cookie_secure_enabled(
        public_url
            .as_deref()
            .is_some_and(|value| value.starts_with("https://")),
    );
    // Clear install-state cookie after callback handling.
    set_cookie_headers(&mut resp, &install_state_cookie("", 0, cookie_secure));
    resp
}

/// Exchange the manifest code with GitHub and store credentials.
/// Extracted so it can be called from both the callback and the JSON API.
async fn exchange_and_store(
    state: &Arc<AppState>,
    code: &str,
    user_id: &str,
    user_email: &str,
) -> Result<Integration, String> {
    let client =
        super::scm_http_client().map_err(|e| format!("failed to build HTTP client: {e}"))?;
    let resp = github_request(
        client.post(format!(
            "{GITHUB_API_BASE_URL}/app-manifests/{code}/conversions"
        )),
        None,
    )
    .send()
    .await
    .map_err(|e| format!("GitHub API request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        error!(status = %status, body = %body, "GitHub manifest conversion failed");
        return Err(format!("GitHub returned {status}"));
    }

    let conversion: GitHubManifestConversionResponse = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub response: {e}"))?;

    let now = now_unix();
    let integration_id = Uuid::new_v4().to_string();
    let display_name = conversion
        .owner
        .as_ref()
        .map(|o| format!("{} ({})", conversion.name, o.login))
        .unwrap_or_else(|| conversion.name.clone());

    let pool = state.db.clone();
    sqlx::query(
        "INSERT INTO integrations (id, provider, host_url, auth_mode, status, display_name, app_id, app_slug, created_by, created_at, updated_at) \
         VALUES (?1, 'github', 'https://github.com', 'github_app', 'active', ?2, ?3, ?4, ?5, ?6, ?6)",
    )
    .bind(&integration_id)
    .bind(&display_name)
    .bind(conversion.id.to_string())
    .bind(&conversion.slug)
    .bind(user_id)
    .bind(now)
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to create integration: {e}"))?;

    let mut credentials: Vec<(&str, &str)> = vec![
        ("app_private_key", &conversion.pem),
        ("client_secret", &conversion.client_secret),
        ("oauth_client_id", &conversion.client_id),
    ];
    if let Some(ref webhook_secret) = conversion.webhook_secret {
        credentials.push(("webhook_secret", webhook_secret));
    }

    for (cred_type, value) in credentials {
        let encrypted = crypto::encrypt(value, &state.encryption_key)
            .map_err(|e| format!("Failed to encrypt {cred_type}: {e}"))?;
        sqlx::query(
            "INSERT INTO integration_credentials (id, integration_id, credential_type, encrypted_value, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&integration_id)
        .bind(cred_type)
        .bind(&encrypted)
        .bind(now)
        .execute(&pool)
        .await
        .map_err(|e| format!("Failed to store {cred_type}: {e}"))?;
    }

    let details = serde_json::json!({
        "provider": "github",
        "app_id": conversion.id,
        "display_name": display_name,
        "created_by": user_email,
    })
    .to_string();
    crate::store::audit_event(
        &pool,
        Some(user_id),
        "integration_created",
        "integration",
        Some(&integration_id),
        Some(&details),
    )
    .await;

    Ok(Integration {
        id: integration_id,
        provider: "github".to_string(),
        host_url: "https://github.com".to_string(),
        auth_mode: "github_app".to_string(),
        status: "active".to_string(),
        status_reason: None,
        status_checked_at: None,
        display_name: Some(display_name),
        app_id: Some(conversion.id.to_string()),
        app_slug: conversion.slug.clone(),
        created_by: user_id.to_string(),
        created_at: now,
        updated_at: now,
    })
}

// ── JSON API fallback: POST /v1/integrations/github/complete ─────

/// Response from GitHub's POST /app-manifests/{code}/conversions endpoint.
#[derive(Debug, Deserialize)]
struct GitHubManifestConversionResponse {
    id: i64,
    slug: Option<String>,
    name: String,
    pem: String,
    webhook_secret: Option<String>,
    client_id: String,
    client_secret: String,
    owner: Option<GitHubOwner>,
}

#[derive(Debug, Deserialize)]
struct GitHubOwner {
    login: String,
}

/// `POST /v1/integrations/github/complete` — exchange manifest code for app credentials.
/// This is the JSON API fallback (e.g. for CLI use). The primary flow uses the callback.
pub async fn github_complete(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<GitHubAppCompleteRequest>,
) -> ApiResult<GitHubAppCompleteResponse> {
    require_github_write(&state, &auth).await?;

    if req.code.is_empty() {
        return Err(bad_request("invalid_input", "code is required"));
    }

    let integration = exchange_and_store(&state, &req.code, &auth.0.user_id, &auth.0.email)
        .await
        .map_err(|msg| bad_gateway("github_conversion_failed", msg))?;

    Ok(Json(GitHubAppCompleteResponse { integration }))
}

// ── Installations sync ───────────────────────────────────────────

/// GitHub API response for listing installations.
#[derive(Debug, Deserialize)]
struct GitHubInstallation {
    id: i64,
    account: GitHubOwner,
    target_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubRepositoriesResponse {
    repositories: Vec<GitHubRepository>,
}

#[derive(Debug, Deserialize)]
struct GitHubRepository {
    id: i64,
    full_name: String,
    default_branch: Option<String>,
    private: bool,
    html_url: Option<String>,
    owner: Option<GitHubRepositoryOwner>,
}

#[derive(Debug, Deserialize)]
struct GitHubRepositoryOwner {
    avatar_url: Option<String>,
}

/// Generate a GitHub App JWT for authenticating as the app.
fn generate_github_jwt(app_id: &str, private_key_pem: &str) -> Result<String, ApiFailure> {
    use jsonwebtoken::{Algorithm, EncodingKey, Header};

    #[derive(Serialize)]
    struct Claims {
        iat: i64,
        exp: i64,
        iss: String,
    }

    let now = now_unix();
    let claims = Claims {
        iat: now - 60,
        exp: now + (10 * 60),
        iss: app_id.to_string(),
    };
    let key = EncodingKey::from_rsa_pem(private_key_pem.as_bytes()).map_err(log_internal_err(
        "key_error",
        "Invalid GitHub App private key",
    ))?;
    jsonwebtoken::encode(&Header::new(Algorithm::RS256), &claims, &key).map_err(log_internal_err(
        "jwt_error",
        "Failed to generate authentication token",
    ))
}

async fn installation_access_token(
    client: &reqwest::Client,
    app_id: &str,
    private_key: &str,
    installation_id: &str,
) -> Result<String, ApiFailure> {
    #[derive(Deserialize)]
    struct TokenResponse {
        token: String,
    }

    let jwt = generate_github_jwt(app_id, private_key)?;
    let response = github_request(
        client.post(format!(
            "{GITHUB_API_BASE_URL}/app/installations/{installation_id}/access_tokens"
        )),
        Some(&format!("Bearer {jwt}")),
    )
    .send()
    .await
    .map_err(log_bad_gateway(
        "github_api_error",
        "Failed to authenticate with GitHub",
    ))?;
    if !response.status().is_success() {
        return Err(bad_gateway(
            "github_api_error",
            format!("GitHub returned {} for access token", response.status()),
        ));
    }

    response
        .json::<TokenResponse>()
        .await
        .map(|response| response.token)
        .map_err(log_bad_gateway(
            "github_parse_error",
            "Failed to parse GitHub response",
        ))
}

pub(crate) async fn load_installation_access_token(
    client: &reqwest::Client,
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    integration_id: &str,
    installation_id: &str,
) -> Result<String, ApiFailure> {
    let row = sqlx::query(
        "SELECT i.app_id, c.encrypted_value FROM integrations i \
         JOIN integration_credentials c ON c.integration_id = i.id \
         WHERE i.id = ?1 AND c.credential_type = 'app_private_key'",
    )
    .bind(integration_id)
    .fetch_optional(pool)
    .await
    .map_err(map_store_error("Failed to load source credentials"))?
    .ok_or_else(|| {
        conflict(
            "missing_credentials",
            "GitHub credentials are missing; reconnect the source",
        )
    })?;
    let app_id: Option<String> = row.get("app_id");
    let encrypted_key: String = row.get("encrypted_value");
    let private_key = crypto::decrypt(&encrypted_key, encryption_key).map_err(log_internal_err(
        "encryption_error",
        "Failed to decrypt source credentials",
    ))?;
    installation_access_token(
        client,
        app_id.as_deref().ok_or_else(|| {
            conflict(
                "missing_credentials",
                "GitHub App ID is missing; reconnect the source",
            )
        })?,
        &private_key,
        installation_id,
    )
    .await
}

async fn installation_client_and_token(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    integration_id: &str,
    installation_id: &str,
) -> Result<(&'static reqwest::Client, String), ApiFailure> {
    let client = super::scm_http_client().map_err(log_internal_err(
        "http_client_error",
        "Failed to create GitHub client",
    ))?;
    let token = load_installation_access_token(
        client,
        pool,
        encryption_key,
        integration_id,
        installation_id,
    )
    .await?;
    Ok((client, token))
}

pub(crate) async fn resolve_branch_commit(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    integration_id: &str,
    installation_id: &str,
    full_name: &str,
    branch: &str,
) -> Result<super::BranchHead, ApiFailure> {
    #[derive(Deserialize)]
    struct CommitResponse {
        sha: String,
        commit: Option<CommitDetail>,
    }
    #[derive(Deserialize)]
    struct CommitDetail {
        message: String,
    }

    let (client, token) =
        installation_client_and_token(pool, encryption_key, integration_id, installation_id)
            .await?;
    let response = github_request(
        client.get(format!(
            "{GITHUB_API_BASE_URL}/repos/{full_name}/commits/{}",
            urlencoding::encode(branch)
        )),
        Some(&format!("Bearer {token}")),
    )
    .send()
    .await
    .map_err(log_bad_gateway(
        "github_api_error",
        "Failed to resolve the GitHub branch",
    ))?;
    if response.status() == StatusCode::NOT_FOUND {
        return Err(bad_request(
            "invalid_ref",
            format!("Branch '{branch}' was not found in the linked repository"),
        ));
    }
    if !response.status().is_success() {
        return Err(bad_gateway(
            "github_api_error",
            format!(
                "GitHub returned {} while resolving the branch",
                response.status()
            ),
        ));
    }

    response
        .json::<CommitResponse>()
        .await
        .map(|response| super::BranchHead {
            sha: response.sha,
            title: response
                .commit
                .and_then(|commit| commit.message.lines().next().map(str::to_string))
                .filter(|title| !title.trim().is_empty()),
        })
        .map_err(log_bad_gateway(
            "github_parse_error",
            "Failed to parse GitHub commit response",
        ))
}

/// Files changed between `base` and `head` (three-dot, so from their merge
/// base). `None` when GitHub truncates the list at 300 files.
pub(crate) async fn changed_files(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    integration_id: &str,
    installation_id: &str,
    full_name: &str,
    base: &str,
    head: &str,
) -> anyhow::Result<Option<Vec<String>>> {
    #[derive(Deserialize)]
    struct CompareResponse {
        #[serde(default)]
        files: Vec<CompareFile>,
    }
    #[derive(Deserialize)]
    struct CompareFile {
        filename: String,
        previous_filename: Option<String>,
    }
    const GITHUB_COMPARE_FILE_LIMIT: usize = 300;

    let (client, token) =
        installation_client_and_token(pool, encryption_key, integration_id, installation_id)
            .await
            .map_err(|(_, body)| anyhow::anyhow!(body.0.error))?;
    let response = github_request(
        client
            .get(format!(
                "{GITHUB_API_BASE_URL}/repos/{full_name}/compare/{}...{}",
                urlencoding::encode(base),
                urlencoding::encode(head)
            ))
            .query(&[("per_page", "1")]),
        Some(&format!("Bearer {token}")),
    )
    .send()
    .await?
    .error_for_status()?
    .json::<CompareResponse>()
    .await?;
    if response.files.len() >= GITHUB_COMPARE_FILE_LIMIT {
        return Ok(None);
    }
    Ok(Some(
        response
            .files
            .into_iter()
            .flat_map(|file| std::iter::once(file.filename).chain(file.previous_filename))
            .collect(),
    ))
}

pub(crate) async fn compare_commits(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    integration_id: &str,
    installation_id: &str,
    full_name: &str,
    base: &str,
    head: &str,
) -> Result<Vec<super::CommitSummary>, ApiFailure> {
    #[derive(Deserialize)]
    struct CompareResponse {
        commits: Vec<CompareCommit>,
    }
    #[derive(Deserialize)]
    struct CompareCommit {
        author: Option<GitHubOwner>,
        commit: GitCommit,
    }
    #[derive(Deserialize)]
    struct GitCommit {
        author: GitAuthor,
        message: String,
    }
    #[derive(Deserialize)]
    struct GitAuthor {
        name: String,
    }

    let (client, token) =
        installation_client_and_token(pool, encryption_key, integration_id, installation_id)
            .await?;
    let response = github_request(
        client.get(format!(
            "{GITHUB_API_BASE_URL}/repos/{full_name}/compare/{}...{}",
            urlencoding::encode(base),
            urlencoding::encode(head)
        )),
        Some(&format!("Bearer {token}")),
    )
    .send()
    .await
    .map_err(log_bad_gateway(
        "github_api_error",
        "Failed to compare repository revisions",
    ))?;
    if !response.status().is_success() {
        return Err(bad_gateway(
            "github_api_error",
            format!(
                "GitHub returned {} while comparing revisions",
                response.status()
            ),
        ));
    }
    response
        .json::<CompareResponse>()
        .await
        .map(|response| {
            response
                .commits
                .into_iter()
                .map(|commit| super::CommitSummary {
                    title: commit
                        .commit
                        .message
                        .lines()
                        .next()
                        .unwrap_or_default()
                        .to_string(),
                    author: commit
                        .author
                        .map(|author| author.login)
                        .unwrap_or(commit.commit.author.name),
                })
                .collect()
        })
        .map_err(log_bad_gateway(
            "github_parse_error",
            "Failed to read repository comparison",
        ))
}

#[allow(clippy::too_many_arguments)]
async fn upsert_github_resource(
    client: &reqwest::Client,
    token: &str,
    patch: Option<(String, &serde_json::Value)>,
    post_url: String,
    post_body: &serde_json::Value,
    resource_noun: &'static str,
    retry_on_unprocessable: bool,
    refused_msg: &'static str,
) -> anyhow::Result<String> {
    #[derive(Deserialize)]
    struct IdResponse {
        id: u64,
    }

    let send = |request: reqwest::RequestBuilder, body: &serde_json::Value| {
        github_request(request, Some(&format!("Bearer {token}")))
            .header("X-GitHub-Api-Version", "2022-11-28")
            .json(body)
            .send()
    };

    if let Some((patch_url, patch_body)) = patch {
        let response = send(client.patch(patch_url), patch_body).await?;
        if response.status().is_success() {
            return Ok(response.json::<IdResponse>().await?.id.to_string());
        }
        let retryable = response.status() == reqwest::StatusCode::NOT_FOUND
            || (retry_on_unprocessable
                && response.status() == reqwest::StatusCode::UNPROCESSABLE_ENTITY);
        if !retryable {
            anyhow::bail!(
                "GitHub returned {} updating a {resource_noun}",
                response.status()
            );
        }
        if retry_on_unprocessable {
            warn!(
                status = %response.status(),
                "GitHub check run could not be updated; creating a new one"
            );
        }
    }

    let response = send(client.post(post_url), post_body).await?;
    if response.status() == reqwest::StatusCode::FORBIDDEN {
        return Err(crate::commit_checks::Refused(refused_msg).into());
    }
    if !response.status().is_success() {
        anyhow::bail!(
            "GitHub returned {} creating a {resource_noun}",
            response.status()
        );
    }
    Ok(response.json::<IdResponse>().await?.id.to_string())
}

/// Create a check run, or update `existing_id` in place. Returns the run's id.
/// A run that GitHub no longer has, or refuses to update, is created again.
pub(crate) async fn upsert_check_run(
    client: &reqwest::Client,
    api_base_url: &str,
    token: &str,
    full_name: &str,
    existing_id: Option<&str>,
    run: &serde_json::Value,
) -> anyhow::Result<String> {
    let update = existing_id.map(|_| {
        let mut body = run.clone();
        if let Some(fields) = body.as_object_mut() {
            fields.remove("head_sha");
        }
        body
    });
    let patch = existing_id.zip(update.as_ref()).map(|(id, body)| {
        (
            format!("{api_base_url}/repos/{full_name}/check-runs/{id}"),
            body,
        )
    });
    upsert_github_resource(
        client,
        token,
        patch,
        format!("{api_base_url}/repos/{full_name}/check-runs"),
        run,
        "check run",
        true,
        "GitHub refused the check run; the app installation needs the checks permission",
    )
    .await
}

/// Create or update an issue comment on a pull request. Returns its id.
pub(crate) async fn upsert_pr_comment(
    client: &reqwest::Client,
    api_base_url: &str,
    token: &str,
    full_name: &str,
    pr_number: i64,
    existing_id: Option<&str>,
    body: &str,
) -> anyhow::Result<String> {
    let payload = serde_json::json!({ "body": body });
    let patch = existing_id.map(|id| {
        (
            format!("{api_base_url}/repos/{full_name}/issues/comments/{id}"),
            &payload,
        )
    });
    upsert_github_resource(
        client,
        token,
        patch,
        format!("{api_base_url}/repos/{full_name}/issues/{pr_number}/comments"),
        &payload,
        "comment",
        false,
        "GitHub refused the pull request comment; the app installation needs write access to pull requests",
    )
    .await
}

/// Fetch every GitHub App installation page before using the result for cleanup.
async fn list_github_installations(
    client: &reqwest::Client,
    jwt: &str,
    api_base_url: &str,
) -> Result<Vec<GitHubInstallation>, String> {
    let mut installations = Vec::new();
    for page in 1.. {
        let resp = github_request(
            client.get(format!(
                "{api_base_url}/app/installations?per_page={GITHUB_PAGE_SIZE}&page={page}"
            )),
            Some(&format!("Bearer {jwt}")),
        )
        .send()
        .await
        .map_err(|e| format!("GitHub API request failed: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            error!(status = %status, body = %body, page, "GitHub installations list failed");
            return Err(format!("GitHub returned {status}"));
        }

        let mut page_items: Vec<GitHubInstallation> = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse GitHub response: {e}"))?;
        let done = page_items.len() < GITHUB_PAGE_SIZE;
        installations.append(&mut page_items);
        if done {
            break;
        }
    }
    Ok(installations)
}

async fn cleanup_removed_repositories(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    repository_ids: &[String],
) -> Result<u64, sqlx::Error> {
    if repository_ids.is_empty() {
        return Ok(0);
    }
    super::cancel_unassigned_builds_for_removed_repositories(tx, repository_ids).await?;
    let ids_json = serde_json::json!(repository_ids).to_string();
    sqlx::query(
        "UPDATE projects SET repository_id = NULL \
         WHERE repository_id IN (SELECT value FROM json_each(?1))",
    )
    .bind(&ids_json)
    .execute(&mut **tx)
    .await?;

    let deleted = sqlx::query(
        "DELETE FROM integration_repositories \
         WHERE id IN (SELECT value FROM json_each(?1)) \
           AND NOT EXISTS (\
             SELECT 1 FROM builds b \
             WHERE b.status IN ('assigned', 'running') \
               AND json_extract(b.config_snapshot, '$.repository_id') = integration_repositories.id\
           )",
    )
    .bind(&ids_json)
    .execute(&mut **tx)
    .await?;
    Ok(deleted.rows_affected())
}

async fn cleanup_stale_installations(
    pool: &sqlx::SqlitePool,
    integration_id: &str,
    synced_external_ids: &[String],
) -> Result<u64, String> {
    let synced_json = serde_json::json!(synced_external_ids).to_string();
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Failed to begin stale installation cleanup: {e}"))?;

    let repository_ids = sqlx::query_scalar::<_, String>(
        "SELECT r.id FROM integration_repositories r \
         JOIN integration_installations i ON i.id = r.installation_id \
         WHERE i.integration_id = ?1 \
           AND i.external_id NOT IN (SELECT value FROM json_each(?2))",
    )
    .bind(integration_id)
    .bind(&synced_json)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("Failed to load repositories from stale installations: {e}"))?;

    cleanup_removed_repositories(&mut tx, &repository_ids)
        .await
        .map_err(|e| format!("Failed to remove repositories from stale installations: {e}"))?;

    let deleted = sqlx::query(
        "DELETE FROM integration_installations \
         WHERE integration_id = ?1 \
           AND external_id NOT IN (SELECT value FROM json_each(?2)) \
           AND NOT EXISTS (\
             SELECT 1 FROM integration_repositories r \
             WHERE r.installation_id = integration_installations.id\
           )",
    )
    .bind(integration_id)
    .bind(&synced_json)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to clean up stale installations: {e}"))?;

    tx.commit()
        .await
        .map_err(|e| format!("Failed to commit stale installation cleanup: {e}"))?;
    Ok(deleted.rows_affected())
}

/// Core sync logic — fetches installations and repos from GitHub, upserts them,
/// and removes stale records that are no longer present on GitHub.
///
/// Callable from both the authenticated handler and the unauthenticated install callback.
pub(crate) async fn perform_sync(
    pool: &sqlx::SqlitePool,
    encryption_key: &[u8],
    integration_id: &str,
) -> Result<Vec<IntegrationInstallation>, String> {
    let row = sqlx::query("SELECT provider, auth_mode, app_id FROM integrations WHERE id = ?1")
        .bind(integration_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("Failed to fetch integration: {e}"))?
        .ok_or_else(|| "Integration not found".to_string())?;

    let provider: String = row.get("provider");
    let auth_mode: String = row.get("auth_mode");
    let app_id: Option<String> = row.get("app_id");
    if provider != "github" || auth_mode != "github_app" {
        return Err("Not a GitHub App integration".to_string());
    }
    let app_id = app_id.ok_or("Integration missing app_id")?;

    let encrypted_key: String = sqlx::query_scalar(
        "SELECT encrypted_value FROM integration_credentials \
         WHERE integration_id = ?1 AND credential_type = 'app_private_key'",
    )
    .bind(integration_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Failed to fetch credentials: {e}"))?
    .ok_or("Integration missing private key")?;

    let private_key = crypto::decrypt(&encrypted_key, encryption_key)
        .map_err(|e| format!("Failed to decrypt credentials: {e}"))?;
    let jwt = generate_github_jwt(&app_id, &private_key)
        .map_err(|(_, e)| format!("JWT generation failed: {}", e.0.error))?;
    let client =
        super::scm_http_client().map_err(|e| format!("failed to build HTTP client: {e}"))?;
    let gh_installations = list_github_installations(client, &jwt, GITHUB_API_BASE_URL).await?;

    let now = now_unix();
    let mut installations = Vec::with_capacity(gh_installations.len());
    let mut synced_external_ids = Vec::with_capacity(gh_installations.len());

    for gh_inst in &gh_installations {
        let external_id = gh_inst.id.to_string();
        synced_external_ids.push(external_id.clone());

        let actual_id: String = sqlx::query_scalar(
            "INSERT INTO integration_installations (id, integration_id, external_id, account_name, account_type, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) \
             ON CONFLICT(integration_id, external_id) DO UPDATE SET \
             account_name = excluded.account_name, account_type = excluded.account_type, updated_at = excluded.updated_at \
             RETURNING id",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(integration_id)
        .bind(&external_id)
        .bind(&gh_inst.account.login)
        .bind(&gh_inst.target_type)
        .bind(now)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Failed to store installation: {e}"))?;

        installations.push(IntegrationInstallation {
            id: actual_id.clone(),
            integration_id: integration_id.to_string(),
            external_id,
            account_name: gh_inst.account.login.clone(),
            account_type: gh_inst.target_type.clone(),
            created_at: now,
        });

        let token =
            installation_access_token(client, &app_id, &private_key, &gh_inst.id.to_string())
                .await
                .map_err(|(_, error)| {
                    format!(
                        "Failed to sync repositories for installation {}: {}",
                        gh_inst.id, error.error
                    )
                })?;
        sync_installation_repos_with_token(
            client,
            pool,
            GITHUB_API_BASE_URL,
            &token,
            gh_inst.id,
            &actual_id,
            now,
        )
        .await
        .map_err(|(_, error)| {
            format!(
                "Failed to sync repositories for installation {}: {}",
                gh_inst.id, error.error
            )
        })?;
    }

    let removed = cleanup_stale_installations(pool, integration_id, &synced_external_ids).await?;
    if removed > 0 {
        info!(integration_id = %integration_id, removed, "removed stale installations");
    }
    info!(
        integration_id = %integration_id,
        installation_count = installations.len(),
        "GitHub installations synced"
    );
    Ok(installations)
}

/// `POST /v1/integrations/{id}/installations` — sync GitHub App installations and repos.
pub async fn sync_installations(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    axum::extract::Path(integration_id): axum::extract::Path<String>,
    Json(_req): Json<SyncInstallationsRequest>,
) -> ApiResult<SyncInstallationsResponse> {
    let pool = require_github_write(&state, &auth).await?;

    let installations = perform_sync(&pool, &state.encryption_key, &integration_id)
        .await
        .map_err(|msg| {
            error!(error = %msg, "sync failed");
            bad_gateway("sync_failed", msg)
        })?;

    Ok(Json(SyncInstallationsResponse { installations }))
}

async fn sync_installation_repos_with_token(
    client: &reqwest::Client,
    pool: &sqlx::SqlitePool,
    api_base_url: &str,
    token: &str,
    installation_id_external: i64,
    installation_id_internal: &str,
    now: i64,
) -> Result<(), ApiFailure> {
    let mut repositories = Vec::new();
    for page in 1.. {
        let repos_resp = github_request(
            client.get(format!(
                "{api_base_url}/installation/repositories?per_page={GITHUB_PAGE_SIZE}&page={page}"
            )),
            Some(&format!("token {token}")),
        )
        .send()
        .await
        .map_err(|e| {
            error!(error = %e, page, "failed to list installation repos");
            bad_gateway("github_api_error", "Failed to list repositories")
        })?;

        if !repos_resp.status().is_success() {
            return Err(bad_gateway(
                "github_api_error",
                format!("GitHub returned {} for repos", repos_resp.status()),
            ));
        }

        let mut response: GitHubRepositoriesResponse = repos_resp.json().await.map_err(|e| {
            error!(error = %e, page, "failed to parse repos response");
            bad_gateway("github_parse_error", "Failed to parse repos response")
        })?;
        let done = response.repositories.len() < GITHUB_PAGE_SIZE;
        repositories.append(&mut response.repositories);
        if done {
            break;
        }
    }

    let mut tx = pool
        .begin()
        .await
        .map_err(map_store_error("Failed to sync repositories"))?;

    let mut synced_repo_ids = Vec::with_capacity(repositories.len());
    for repo in &repositories {
        let external_id = repo.id.to_string();
        synced_repo_ids.push(external_id.clone());

        sqlx::query(
            "INSERT INTO integration_repositories (id, installation_id, external_id, full_name, default_branch, is_private, html_url, avatar_url, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9) \
             ON CONFLICT(installation_id, external_id) DO UPDATE SET \
             full_name = excluded.full_name, default_branch = excluded.default_branch, \
             is_private = excluded.is_private, html_url = excluded.html_url, avatar_url = excluded.avatar_url, updated_at = excluded.updated_at",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(installation_id_internal)
        .bind(&external_id)
        .bind(&repo.full_name)
        .bind(&repo.default_branch)
        .bind(repo.private as i32)
        .bind(&repo.html_url)
        .bind(repo.owner.as_ref().and_then(|owner| owner.avatar_url.as_ref()))
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(map_store_error("Failed to store repository"))?;
    }

    let synced_json = serde_json::json!(synced_repo_ids).to_string();
    let repository_ids = sqlx::query_scalar::<_, String>(
        "SELECT id FROM integration_repositories \
         WHERE installation_id = ?1 \
           AND external_id NOT IN (SELECT value FROM json_each(?2))",
    )
    .bind(installation_id_internal)
    .bind(&synced_json)
    .fetch_all(&mut *tx)
    .await
    .map_err(map_store_error("Failed to clean up stale repositories"))?;
    let removed = cleanup_removed_repositories(&mut tx, &repository_ids)
        .await
        .map_err(map_store_error("Failed to clean up stale repositories"))?;

    tx.commit()
        .await
        .map_err(map_store_error("Failed to sync repositories"))?;

    if removed > 0 {
        info!(
            installation_id = %installation_id_external,
            removed,
            "removed stale repos"
        );
    }
    info!(
        installation_id = %installation_id_external,
        repo_count = repositories.len(),
        "repos synced"
    );

    Ok(())
}

// ── HTML helpers (re-exported from parent module) ─────────────────
use super::{
    error_page, favicon_data_uri, html_escape, require_remote_mode, validate_redirect_origin,
};
