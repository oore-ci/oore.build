use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Context;
use axum::Json;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use oore_contract::ApiError;

/// Current UNIX timestamp in seconds.
pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

/// Resolve the daemon data root directory.
///
/// Resolution order, shared with the `oore` CLI:
/// 1. `OORED_DATA_DIR`
/// 2. `OORE_DATA_DIR`
/// 3. Platform default: `dirs::data_dir()/oore`
pub fn resolve_oored_data_dir() -> anyhow::Result<PathBuf> {
    oore_contract::data_paths::resolve_data_dir(|key| std::env::var(key).ok(), dirs::data_dir())
        .context("could not determine platform data directory (dirs::data_dir)")
}

/// Extract a Bearer token from the Authorization header.
pub fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
}

/// A 429 answer for a stream or rate limit: the error body names the limit
/// and how to recover, and `Retry-After` says when to try again.
pub fn limit_reached_response(
    code: &str,
    message: impl Into<String>,
    retry_after_secs: u64,
) -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        [(header::RETRY_AFTER, retry_after_secs.to_string())],
        Json(ApiError::new(code, message)),
    )
        .into_response()
}

/// Standard failure response type for HTTP handlers.
pub type ApiFailure = (StatusCode, Json<ApiError>);

/// Standard JSON handler result type.
pub type ApiResult<T> = Result<Json<T>, ApiFailure>;

/// Convenience error constructor for API error responses.
pub fn api_err(status: StatusCode, code: &str, message: impl Into<String>) -> ApiFailure {
    (status, Json(ApiError::new(code, message)))
}

pub fn bad_request(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::BAD_REQUEST, code, message)
}

pub fn unauthorized(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::UNAUTHORIZED, code, message)
}

pub fn forbidden(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::FORBIDDEN, code, message)
}

pub fn not_found(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::NOT_FOUND, code, message)
}

pub fn conflict(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::CONFLICT, code, message)
}

pub fn bad_gateway(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::BAD_GATEWAY, code, message)
}

pub fn internal_err(code: &str, message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::INTERNAL_SERVER_ERROR, code, message)
}

/// Convenience extension methods for reading optional/boolean/parsed columns from `SqliteRow`.
pub trait SqliteRowExt {
    fn opt<'r, T>(&'r self, col: &str) -> Option<T>
    where
        Option<T>: sqlx::Decode<'r, sqlx::Sqlite> + sqlx::Type<sqlx::Sqlite>;

    fn opt_parsed<T: std::str::FromStr>(&self, col: &str) -> Option<T>;

    fn flag(&self, col: &str) -> bool;
}

impl SqliteRowExt for sqlx::sqlite::SqliteRow {
    fn opt<'r, T>(&'r self, col: &str) -> Option<T>
    where
        Option<T>: sqlx::Decode<'r, sqlx::Sqlite> + sqlx::Type<sqlx::Sqlite>,
    {
        use sqlx::Row;
        self.try_get::<Option<T>, _>(col).ok().flatten()
    }

    fn opt_parsed<T: std::str::FromStr>(&self, col: &str) -> Option<T> {
        self.opt::<String>(col).and_then(|raw| raw.parse().ok())
    }

    fn flag(&self, col: &str) -> bool {
        use sqlx::Row;
        self.get::<i64, _>(col) != 0
    }
}

/// Decodes a standard base64 payload, returning a 400 API failure on invalid input.
pub fn decode_b64(encoded: &str, code: &str, message: &str) -> Result<Vec<u8>, ApiFailure> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| api_err(StatusCode::BAD_REQUEST, code, message))
}

/// Logs a storage error and returns a 500 `store_error` API failure.
pub fn store_error(context: &str, error: impl std::fmt::Display) -> ApiFailure {
    tracing::error!(error = %error, "{context}");
    api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", context)
}

/// Logs an error and returns an [`ApiFailure`] with the given status, code, and static message.
pub fn log_api_err<E: std::fmt::Display>(
    status: StatusCode,
    code: &'static str,
    message: &'static str,
) -> impl FnOnce(E) -> ApiFailure {
    move |error| {
        tracing::error!(error = %error, "{message}");
        api_err(status, code, message)
    }
}

pub fn log_bad_request<E: std::fmt::Display>(
    code: &'static str,
    message: &'static str,
) -> impl FnOnce(E) -> ApiFailure {
    log_api_err(StatusCode::BAD_REQUEST, code, message)
}

pub fn log_bad_gateway<E: std::fmt::Display>(
    code: &'static str,
    message: &'static str,
) -> impl FnOnce(E) -> ApiFailure {
    log_api_err(StatusCode::BAD_GATEWAY, code, message)
}

pub fn log_internal_err<E: std::fmt::Display>(
    code: &'static str,
    message: &'static str,
) -> impl FnOnce(E) -> ApiFailure {
    log_api_err(StatusCode::INTERNAL_SERVER_ERROR, code, message)
}

/// Closure form of [`store_error`] for `.map_err(map_store_error("..."))`.
pub fn map_store_error<E: std::fmt::Display>(
    message: &'static str,
) -> impl FnOnce(E) -> ApiFailure {
    move |error| store_error(message, error)
}

/// Constant-time byte comparison.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// Trims an optional string and turns empty/whitespace-only values into `None`.
pub fn trim_opt(value: Option<String>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

/// Escapes HTML special characters (`&`, `<`, `>`, `"`, `'`).
pub fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Collapses control characters/whitespace and truncates to `max` Unicode scalar values.
pub fn clean_text(raw: &str, max: usize) -> String {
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

/// Upper-median of an integer slice (used by queue and digest summaries).
pub fn median_upper(values: &mut [i64]) -> Option<i64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable();
    Some(values[values.len() / 2])
}

/// Canonical OIDC-style subject identifier for a local user account.
pub fn local_subject_for_email(email: &str) -> String {
    format!("local::{}", email.trim().to_lowercase())
}

/// Canonical subject identifier for a trusted-proxy user account.
pub fn trusted_proxy_subject_for_email(email: &str) -> String {
    format!("trusted-proxy::{}", email.trim().to_lowercase())
}

/// Returns whether a pipeline row with `pipeline_id` exists.
pub async fn pipeline_exists(
    pool: &sqlx::SqlitePool,
    pipeline_id: &str,
) -> Result<bool, sqlx::Error> {
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM pipelines WHERE id = ?1")
        .bind(pipeline_id)
        .fetch_optional(pool)
        .await?;
    Ok(exists.is_some())
}

/// Whether a write failed on a UNIQUE constraint, as when a concurrent request
/// inserted the same name between a check and the insert.
pub fn is_unique_violation(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(db) if db.is_unique_violation())
}

/// Whether a write failed on a FOREIGN KEY constraint, as when a concurrent
/// request removed or attached the referenced row.
pub fn is_foreign_key_violation(error: &sqlx::Error) -> bool {
    // SQLite reports an `ON DELETE RESTRICT` refusal with the trigger
    // constraint code, which sqlx does not classify as a foreign key error.
    matches!(error, sqlx::Error::Database(db)
        if db.is_foreign_key_violation() || db.message().contains("FOREIGN KEY constraint failed"))
}
