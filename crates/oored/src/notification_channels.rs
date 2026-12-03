use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use oore_contract::{
    ApiError, CreateNotificationChannelRequest, DeleteNotificationChannelResponse,
    ListNotificationChannelsResponse, ListNotificationDeliveriesResponse, NotificationChannel,
    NotificationChannelResponse, NotificationChannelType, NotificationDelivery,
    NotificationDeliveryStatus, SlackMention, SmtpConfig, SmtpConfigSummary,
    TestNotificationChannelResponse, UpdateNotificationChannelRequest,
};
use serde::Deserialize;
use sqlx::{QueryBuilder, Row, Sqlite};
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::crypto;
use crate::extractors::AuthUser;
use crate::notification_dispatch::{normalize_slack_identity, parse_slack_mentions};
use crate::rbac::check_permission;
use crate::store::write_audit_log;
use crate::util::{api_err, now_unix};

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

// ── Row helpers ─────────────────────────────────────────────────

fn row_to_channel(row: &sqlx::sqlite::SqliteRow) -> NotificationChannel {
    let events_json: Option<String> = row.get("event_filter_json");
    let events: Vec<String> = events_json
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default();

    let channel_type_str: String = row.get("channel_type");
    let channel_type = channel_type_str
        .parse::<NotificationChannelType>()
        .unwrap_or(NotificationChannelType::Webhook);

    let enabled_int: i32 = row.get("enabled");
    let encrypted_url: Option<String> = row.get("encrypted_url");
    let encrypted_secret: Option<String> = row.get("encrypted_secret");
    let encrypted_config: Option<String> = row.get("encrypted_config");

    NotificationChannel {
        id: row.get("id"),
        name: row.get("name"),
        channel_type,
        enabled: enabled_int != 0,
        events,
        project_id: row.try_get("project_id").ok().flatten(),
        has_url: encrypted_url.is_some(),
        has_secret: encrypted_secret.is_some(),
        has_smtp_config: encrypted_config.is_some(),
        url_host: None,
        smtp_summary: None,
        slack_mentions: parse_slack_mentions(
            row.try_get::<Option<String>, _>("slack_mentions_json")
                .ok()
                .flatten()
                .as_deref(),
        ),
        slack_channel_id: row.try_get("slack_channel_id").ok().flatten(),
        created_by: row.get("created_by"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

/// Adds the readable parts of a channel's encrypted settings, so the edit form
/// can show where alerts go without exposing passwords or URL tokens.
fn row_to_channel_detail(row: &sqlx::sqlite::SqliteRow, key: &[u8]) -> NotificationChannel {
    let mut channel = row_to_channel(row);
    let decrypt = |column: &str| {
        row.get::<Option<String>, _>(column)
            .and_then(|value| crypto::decrypt(&value, key).inspect_err(|e| {
                warn!(error = %e, channel_id = %channel.id, column, "failed to decrypt notification channel setting");
            }).ok())
    };
    channel.url_host = decrypt("encrypted_url")
        .and_then(|value| url::Url::parse(&value).ok())
        .and_then(|url| url.host_str().map(str::to_string));
    channel.smtp_summary = decrypt("encrypted_config")
        .and_then(|value| serde_json::from_str::<SmtpConfig>(&value).ok())
        .map(|config| SmtpConfigSummary {
            host: config.host,
            port: config.port,
            username: config.username,
            tls_mode: config.tls_mode,
            from_address: config.from_address,
            recipients: config.recipients,
        });
    channel
}

fn row_to_delivery(row: &sqlx::sqlite::SqliteRow) -> NotificationDelivery {
    let status_str: String = row.get("status");
    let status = match status_str.as_str() {
        "delivered" => NotificationDeliveryStatus::Delivered,
        "failed" => NotificationDeliveryStatus::Failed,
        _ => NotificationDeliveryStatus::Pending,
    };

    NotificationDelivery {
        id: row.get("id"),
        channel_id: row.get("channel_id"),
        build_id: row.try_get("build_id").ok().flatten(),
        release_id: row.try_get("release_id").ok().flatten(),
        event_type: row.get("event_type"),
        status,
        attempt_count: row.get("attempt_count"),
        last_error: row.get("last_error"),
        created_at: row.get("created_at"),
        delivered_at: row.get("delivered_at"),
    }
}

// ── Validation ──────────────────────────────────────────────────

const VALID_EVENTS: &[&str] = &[
    "succeeded",
    "failed",
    "canceled",
    "timed_out",
    "expired",
    "build_approval_needed",
    "runner_offline",
    "release_uploaded",
    "release_blocked",
    "release_submitted",
    "release_approved",
    "release_rejected",
    "release_live",
    "rollout_step_raised",
    "rollout_halted",
    "rollout_completed",
    "release_approval_needed",
    "release_failed",
    "qa_feedback",
    "signing_expiring",
    "approval_requested",
];

fn validate_events(events: &[String]) -> Result<(), (StatusCode, Json<ApiError>)> {
    for event in events {
        if !VALID_EVENTS.contains(&event.as_str()) {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                format!(
                    "invalid event filter '{}'; valid values: {}",
                    event,
                    VALID_EVENTS.join(", ")
                ),
            ));
        }
    }
    Ok(())
}

fn validate_url(url: &str) -> Result<(), (StatusCode, Json<ApiError>)> {
    let parsed = url::Url::parse(url).map_err(|_| {
        api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "invalid URL format",
        )
    })?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "URL must use http or https scheme",
        ));
    }
    Ok(())
}

/// Check that a project scope names an existing project. `None` and empty
/// strings mean instance-wide.
async fn validate_project_scope(
    pool: &sqlx::SqlitePool,
    project_id: Option<&str>,
) -> Result<Option<String>, (StatusCode, Json<ApiError>)> {
    let Some(project_id) = project_id.map(str::trim).filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    let exists = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM projects WHERE id = ?1")
        .bind(project_id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to check notification channel project");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to check project",
            )
        })?;
    if exists == 0 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "project_id does not match a project",
        ));
    }
    Ok(Some(project_id.to_string()))
}

fn validate_slack_bot_token(
    channel_type: NotificationChannelType,
    secret: Option<&str>,
) -> Result<(), (StatusCode, Json<ApiError>)> {
    let token = secret.unwrap_or_default();
    if channel_type == NotificationChannelType::Slack
        && !token.is_empty()
        && !token.starts_with("xoxb-")
    {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Slack bot token must start with xoxb-",
        ));
    }
    Ok(())
}

const MAX_SLACK_MENTIONS: usize = 500;
const MAX_SLACK_IDENTITY_LEN: usize = 320;

/// Check Slack member mappings and return them as stored: identities trimmed
/// and lowercased, `None` when there are none.
fn validate_slack_mentions(
    channel_type: NotificationChannelType,
    mentions: &[SlackMention],
) -> Result<Option<String>, (StatusCode, Json<ApiError>)> {
    if mentions.is_empty() {
        return Ok(None);
    }
    let invalid = |message: String| api_err(StatusCode::BAD_REQUEST, "invalid_input", message);
    if channel_type != NotificationChannelType::Slack {
        return Err(invalid(
            "slack_mentions is only allowed for slack channels".to_string(),
        ));
    }
    if mentions.len() > MAX_SLACK_MENTIONS {
        return Err(invalid(format!(
            "at most {MAX_SLACK_MENTIONS} Slack mentions are allowed"
        )));
    }
    let mut cleaned: Vec<SlackMention> = Vec::with_capacity(mentions.len());
    for mention in mentions {
        let identity = normalize_slack_identity(&mention.identity);
        if identity.is_empty() || identity.chars().count() > MAX_SLACK_IDENTITY_LEN {
            return Err(invalid(format!(
                "Slack mention identity must be 1-{MAX_SLACK_IDENTITY_LEN} characters"
            )));
        }
        if identity.chars().any(char::is_whitespace) {
            return Err(invalid(format!(
                "Slack mention identity '{identity}' must not contain spaces"
            )));
        }
        let member_id = mention.member_id.trim();
        if !is_slack_member_id(member_id) {
            return Err(invalid(format!(
                "'{member_id}' is not a Slack member ID (for example U0123ABCD)"
            )));
        }
        if cleaned.iter().any(|existing| existing.identity == identity) {
            return Err(invalid(format!(
                "Slack mention identity '{identity}' is listed more than once"
            )));
        }
        cleaned.push(SlackMention {
            identity,
            member_id: member_id.to_string(),
        });
    }
    serde_json::to_string(&cleaned).map(Some).map_err(|e| {
        error!(error = %e, "failed to serialize Slack mentions");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "serialization_error",
            "Failed to save Slack mentions",
        )
    })
}

/// A Slack channel ID as stored: trimmed, `None` when empty. Public
/// channels start with C, private ones with G.
fn validate_slack_channel_id(
    channel_type: NotificationChannelType,
    value: Option<&str>,
) -> Result<Option<String>, (StatusCode, Json<ApiError>)> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if channel_type != NotificationChannelType::Slack {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "slack_channel_id is only allowed for slack channels",
        ));
    }
    let valid = value.len() <= 24
        && value.len() >= 9
        && matches!(value.as_bytes()[0], b'C' | b'G')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit());
    if !valid {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            format!("'{value}' is not a Slack channel ID (for example C0123ABCD)"),
        ));
    }
    Ok(Some(value.to_string()))
}

/// Slack user IDs start with U (or W on Enterprise Grid) followed by
/// uppercase letters and digits.
fn is_slack_member_id(value: &str) -> bool {
    let mut chars = value.chars();
    matches!(chars.next(), Some('U' | 'W'))
        && (3..=24).contains(&value.len())
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

fn validate_smtp_config(config: &SmtpConfig) -> Result<(), (StatusCode, Json<ApiError>)> {
    if config.host.trim().is_empty() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "SMTP host must not be empty",
        ));
    }
    if config.port == 0 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "SMTP port must be between 1 and 65535",
        ));
    }
    if !config.from_address.contains('@') {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "from_address must be a valid email address",
        ));
    }
    if config.recipients.is_empty() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "at least one recipient is required",
        ));
    }
    for r in &config.recipients {
        if !r.contains('@') {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                format!("invalid recipient email address: {r}"),
            ));
        }
    }
    Ok(())
}

// ── Handlers ────────────────────────────────────────────────────

/// `POST /v1/settings/notification-channels` — create a notification channel.
pub async fn create_notification_channel(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<CreateNotificationChannelRequest>,
) -> ApiResult<NotificationChannelResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;

    let name = req.name.trim();
    if name.is_empty() || name.len() > 200 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "name must be 1-200 characters",
        ));
    }

    validate_events(&req.events)?;
    let slack_mentions_json = validate_slack_mentions(req.channel_type, &req.slack_mentions)?;
    let slack_channel_id =
        validate_slack_channel_id(req.channel_type, req.slack_channel_id.as_deref())?;

    let pool = &state.db;
    let project_id = validate_project_scope(pool, req.project_id.as_deref()).await?;

    let id = Uuid::new_v4().to_string();
    let now = now_unix();
    let channel_type_str = req.channel_type.to_string();

    // Branch on channel type for field validation and encryption
    let (encrypted_url, encrypted_secret, encrypted_config) = match req.channel_type {
        NotificationChannelType::Webhook
        | NotificationChannelType::Mattermost
        | NotificationChannelType::Slack => {
            let url = req.url.as_deref().ok_or_else(|| {
                api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "url is required for webhook, mattermost and slack channels",
                )
            })?;
            if req.smtp_config.is_some() {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "smtp_config is not allowed for webhook, mattermost and slack channels",
                ));
            }
            validate_url(url)?;
            validate_slack_bot_token(req.channel_type, req.secret.as_deref())?;

            let enc_url = crypto::encrypt(url, &state.encryption_key).map_err(|e| {
                error!(error = %e, "failed to encrypt notification channel URL");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "encryption_error",
                    "Failed to encrypt channel URL",
                )
            })?;

            let enc_secret = req
                .secret
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(|s| crypto::encrypt(s, &state.encryption_key))
                .transpose()
                .map_err(|e| {
                    error!(error = %e, "failed to encrypt notification channel secret");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "encryption_error",
                        "Failed to encrypt channel secret",
                    )
                })?;

            (Some(enc_url), enc_secret, None)
        }
        NotificationChannelType::Email => {
            let smtp_config = req.smtp_config.as_ref().ok_or_else(|| {
                api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "smtp_config is required for email channels",
                )
            })?;
            if req.url.is_some() {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "url is not allowed for email channels",
                ));
            }
            validate_smtp_config(smtp_config)?;

            let config_json = serde_json::to_string(smtp_config).map_err(|e| {
                error!(error = %e, "failed to serialize SMTP config");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "serialization_error",
                    "Failed to serialize SMTP config",
                )
            })?;
            let enc_config = crypto::encrypt(&config_json, &state.encryption_key).map_err(|e| {
                error!(error = %e, "failed to encrypt SMTP config");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "encryption_error",
                    "Failed to encrypt SMTP config",
                )
            })?;

            (None, None, Some(enc_config))
        }
    };

    let events_json = if req.events.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&req.events).unwrap_or_else(|_| "[]".to_string()))
    };

    sqlx::query(
        "INSERT INTO notification_channels \
         (id, name, channel_type, enabled, event_filter_json, project_id, encrypted_url, encrypted_secret, encrypted_config, created_by, created_at, updated_at, slack_mentions_json, slack_channel_id) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12, ?13)",
    )
    .bind(&id)
    .bind(name)
    .bind(&channel_type_str)
    .bind(req.enabled as i32)
    .bind(&events_json)
    .bind(&project_id)
    .bind(&encrypted_url)
    .bind(&encrypted_secret)
    .bind(&encrypted_config)
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&slack_mentions_json)
    .bind(&slack_channel_id)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to insert notification channel");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to create notification channel",
        )
    })?;

    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "notification_channel_created",
        "notification_channel",
        Some(&id),
        Some(&format!("type={channel_type_str}, name={name}")),
    )
    .await;

    info!(channel_id = %id, channel_type = %channel_type_str, name = %name, "notification channel created");

    let channel = NotificationChannel {
        id,
        name: name.to_string(),
        channel_type: req.channel_type,
        enabled: req.enabled,
        events: req.events,
        project_id,
        has_url: encrypted_url.is_some(),
        has_secret: encrypted_secret.is_some(),
        has_smtp_config: encrypted_config.is_some(),
        url_host: None,
        smtp_summary: None,
        slack_mentions: parse_slack_mentions(slack_mentions_json.as_deref()),
        slack_channel_id,
        created_by: Some(auth.0.user_id),
        created_at: now,
        updated_at: now,
    };

    Ok(Json(NotificationChannelResponse { channel }))
}

#[derive(Debug, Deserialize)]
pub struct ListNotificationChannelsQuery {
    pub q: Option<String>,
    pub sort: Option<String>,
    pub direction: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// `GET /v1/settings/notification-channels` — list notification channels.
pub async fn list_notification_channels(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Query(params): Query<ListNotificationChannelsQuery>,
) -> ApiResult<ListNotificationChannelsResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;

    let pool = &state.db;

    let limit = params.limit.unwrap_or(20).clamp(1, 100);
    let offset = params.offset.unwrap_or(0).max(0);
    let search = params.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    let order = match params.sort.as_deref() {
        Some("type") => "channel_type",
        Some("status") => "enabled",
        Some("updated_at") => "updated_at",
        _ => "name",
    };
    let direction = if params.direction.as_deref() == Some("desc") {
        "DESC"
    } else {
        "ASC"
    };

    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM notification_channels");
    if let Some(search) = search {
        count
            .push(" WHERE lower(name || ' ' || channel_type || ' ' || COALESCE(event_filter_json, '')) LIKE ")
            .push_bind(format!("%{}%", search.to_lowercase()));
    }
    let total: i64 = count
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to count notification channels");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to list notification channels",
            )
        })?;

    let mut query = QueryBuilder::<Sqlite>::new("SELECT * FROM notification_channels");
    if let Some(search) = search {
        query
            .push(" WHERE lower(name || ' ' || channel_type || ' ' || COALESCE(event_filter_json, '')) LIKE ")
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
        error!(error = %e, "failed to list notification channels");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list notification channels",
        )
    })?;

    let channels = rows.iter().map(row_to_channel).collect();

    Ok(Json(ListNotificationChannelsResponse { channels, total }))
}

/// `GET /v1/settings/notification-channels/{id}` — get a single notification channel.
pub async fn get_notification_channel(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<NotificationChannelResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;

    let pool = &state.db;

    let row = sqlx::query("SELECT * FROM notification_channels WHERE id = ?1")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch notification channel");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch notification channel",
            )
        })?
        .ok_or_else(|| {
            api_err(
                StatusCode::NOT_FOUND,
                "not_found",
                "Notification channel not found",
            )
        })?;

    Ok(Json(NotificationChannelResponse {
        channel: row_to_channel_detail(&row, &state.encryption_key),
    }))
}

/// `PUT /v1/settings/notification-channels/{id}` — update a notification channel.
pub async fn update_notification_channel(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(req): Json<UpdateNotificationChannelRequest>,
) -> ApiResult<NotificationChannelResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;

    let pool = &state.db;

    // Verify channel exists
    let existing = sqlx::query("SELECT * FROM notification_channels WHERE id = ?1")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch notification channel");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch notification channel",
            )
        })?
        .ok_or_else(|| {
            api_err(
                StatusCode::NOT_FOUND,
                "not_found",
                "Notification channel not found",
            )
        })?;

    let now = now_unix();

    // Build update fields
    let name = req
        .name
        .as_deref()
        .map(|n| n.trim())
        .unwrap_or_else(|| existing.get::<&str, _>("name"));

    if name.is_empty() || name.len() > 200 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "name must be 1-200 characters",
        ));
    }

    let enabled = req
        .enabled
        .unwrap_or_else(|| existing.get::<i32, _>("enabled") != 0);

    let events_json = if let Some(ref events) = req.events {
        validate_events(events)?;
        if events.is_empty() {
            None
        } else {
            Some(serde_json::to_string(events).unwrap_or_else(|_| "[]".to_string()))
        }
    } else {
        existing.get::<Option<String>, _>("event_filter_json")
    };

    let project_id = match req.project_id.as_deref() {
        Some(project_id) => validate_project_scope(pool, Some(project_id)).await?,
        None => existing
            .try_get::<Option<String>, _>("project_id")
            .ok()
            .flatten(),
    };

    // Determine existing channel type for field-level validation
    let channel_type_str: String = existing.get("channel_type");
    let channel_type = channel_type_str
        .parse::<NotificationChannelType>()
        .unwrap_or(NotificationChannelType::Webhook);

    let slack_mentions_json = match req.slack_mentions.as_deref() {
        Some(mentions) => validate_slack_mentions(channel_type, mentions)?,
        None => existing
            .try_get::<Option<String>, _>("slack_mentions_json")
            .ok()
            .flatten(),
    };

    let slack_channel_id = match req.slack_channel_id.as_deref() {
        Some(value) => validate_slack_channel_id(channel_type, Some(value))?,
        None => existing
            .try_get::<Option<String>, _>("slack_channel_id")
            .ok()
            .flatten(),
    };

    let (encrypted_url, encrypted_secret, encrypted_config) = match channel_type {
        NotificationChannelType::Webhook
        | NotificationChannelType::Mattermost
        | NotificationChannelType::Slack => {
            if req.smtp_config.is_some() {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "smtp_config is not allowed for webhook, mattermost and slack channels",
                ));
            }

            let enc_url = if let Some(ref url) = req.url {
                validate_url(url)?;
                Some(crypto::encrypt(url, &state.encryption_key).map_err(|e| {
                    error!(error = %e, "failed to encrypt URL");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "encryption_error",
                        "Failed to encrypt URL",
                    )
                })?)
            } else {
                existing.get::<Option<String>, _>("encrypted_url")
            };

            validate_slack_bot_token(channel_type, req.secret.as_deref())?;
            let enc_secret = if let Some(ref secret) = req.secret {
                if secret.is_empty() {
                    None
                } else {
                    Some(crypto::encrypt(secret, &state.encryption_key).map_err(|e| {
                        error!(error = %e, "failed to encrypt secret");
                        api_err(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "encryption_error",
                            "Failed to encrypt secret",
                        )
                    })?)
                }
            } else {
                existing.get::<Option<String>, _>("encrypted_secret")
            };

            (
                enc_url,
                enc_secret,
                existing.get::<Option<String>, _>("encrypted_config"),
            )
        }
        NotificationChannelType::Email => {
            if req.url.is_some() {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "url is not allowed for email channels",
                ));
            }
            if req.secret.is_some() {
                return Err(api_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_input",
                    "secret is not allowed for email channels",
                ));
            }

            let enc_config = if let Some(ref update_smtp) = req.smtp_config {
                // Merge partial update with existing config
                let existing_config_enc: Option<String> = existing.get("encrypted_config");
                let mut config: SmtpConfig = if let Some(ref enc) = existing_config_enc {
                    let json = crypto::decrypt(enc, &state.encryption_key).map_err(|e| {
                        error!(error = %e, "failed to decrypt existing SMTP config");
                        api_err(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "decryption_error",
                            "Failed to decrypt existing SMTP config",
                        )
                    })?;
                    serde_json::from_str(&json).map_err(|e| {
                        error!(error = %e, "failed to deserialize existing SMTP config");
                        api_err(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "deserialization_error",
                            "Failed to parse existing SMTP config",
                        )
                    })?
                } else {
                    return Err(api_err(
                        StatusCode::BAD_REQUEST,
                        "invalid_state",
                        "Email channel has no existing SMTP config",
                    ));
                };

                let authority_changed = update_smtp
                    .host
                    .as_ref()
                    .is_some_and(|host| host != &config.host)
                    || update_smtp.port.is_some_and(|port| port != config.port)
                    || update_smtp
                        .username
                        .as_ref()
                        .is_some_and(|username| username != &config.username)
                    || update_smtp
                        .tls_mode
                        .is_some_and(|tls_mode| tls_mode != config.tls_mode);
                let has_fresh_password = update_smtp
                    .password
                    .as_ref()
                    .is_some_and(|password| !password.is_empty());
                if authority_changed && !has_fresh_password {
                    return Err(api_err(
                        StatusCode::BAD_REQUEST,
                        "smtp_password_required_for_authority_change",
                        "SMTP password is required when server or authentication settings change",
                    ));
                }

                // Apply partial updates
                if let Some(ref host) = update_smtp.host {
                    config.host = host.clone();
                }
                if let Some(port) = update_smtp.port {
                    config.port = port;
                }
                if let Some(ref username) = update_smtp.username {
                    config.username = username.clone();
                }
                if let Some(ref password) = update_smtp.password {
                    config.password = password.clone();
                }
                if let Some(tls_mode) = update_smtp.tls_mode {
                    config.tls_mode = tls_mode;
                }
                if let Some(ref from_address) = update_smtp.from_address {
                    config.from_address = from_address.clone();
                }
                if let Some(ref recipients) = update_smtp.recipients {
                    config.recipients = recipients.clone();
                }

                validate_smtp_config(&config)?;

                let config_json = serde_json::to_string(&config).map_err(|e| {
                    error!(error = %e, "failed to serialize SMTP config");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "serialization_error",
                        "Failed to serialize SMTP config",
                    )
                })?;
                Some(
                    crypto::encrypt(&config_json, &state.encryption_key).map_err(|e| {
                        error!(error = %e, "failed to encrypt SMTP config");
                        api_err(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "encryption_error",
                            "Failed to encrypt SMTP config",
                        )
                    })?,
                )
            } else {
                existing.get::<Option<String>, _>("encrypted_config")
            };

            (
                existing.get::<Option<String>, _>("encrypted_url"),
                existing.get::<Option<String>, _>("encrypted_secret"),
                enc_config,
            )
        }
    };

    sqlx::query(
        "UPDATE notification_channels \
         SET name = ?1, enabled = ?2, event_filter_json = ?3, \
             encrypted_url = ?4, encrypted_secret = ?5, encrypted_config = ?6, updated_at = ?7, \
             project_id = ?9, slack_mentions_json = ?10, slack_channel_id = ?11 \
         WHERE id = ?8",
    )
    .bind(name)
    .bind(enabled as i32)
    .bind(&events_json)
    .bind(&encrypted_url)
    .bind(&encrypted_secret)
    .bind(&encrypted_config)
    .bind(now)
    .bind(&id)
    .bind(&project_id)
    .bind(&slack_mentions_json)
    .bind(&slack_channel_id)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to update notification channel");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to update notification channel",
        )
    })?;

    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "notification_channel_updated",
        "notification_channel",
        Some(&id),
        None,
    )
    .await;

    info!(channel_id = %id, "notification channel updated");

    // Reload from DB
    let row = sqlx::query("SELECT * FROM notification_channels WHERE id = ?1")
        .bind(&id)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to reload notification channel");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to reload notification channel",
            )
        })?;

    Ok(Json(NotificationChannelResponse {
        channel: row_to_channel_detail(&row, &state.encryption_key),
    }))
}

/// `DELETE /v1/settings/notification-channels/{id}` — delete a notification channel.
pub async fn delete_notification_channel(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<DeleteNotificationChannelResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;

    let pool = &state.db;

    let result = sqlx::query("DELETE FROM notification_channels WHERE id = ?1")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to delete notification channel");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to delete notification channel",
            )
        })?;

    if result.rows_affected() == 0 {
        return Err(api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Notification channel not found",
        ));
    }

    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "notification_channel_deleted",
        "notification_channel",
        Some(&id),
        None,
    )
    .await;

    info!(channel_id = %id, "notification channel deleted");

    Ok(Json(DeleteNotificationChannelResponse { deleted: true }))
}

/// `POST /v1/settings/notification-channels/{id}/test` — send a test notification.
pub async fn test_notification_channel(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<TestNotificationChannelResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "write").await?;

    let pool = &state.db;

    let row = sqlx::query("SELECT * FROM notification_channels WHERE id = ?1")
        .bind(&id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to fetch notification channel");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to fetch notification channel",
            )
        })?
        .ok_or_else(|| {
            api_err(
                StatusCode::NOT_FOUND,
                "not_found",
                "Notification channel not found",
            )
        })?;

    let channel_type_str: String = row.get("channel_type");
    let channel_type = channel_type_str
        .parse::<NotificationChannelType>()
        .unwrap_or(NotificationChannelType::Webhook);

    let result = match channel_type {
        NotificationChannelType::Email => {
            let encrypted_config: Option<String> = row.get("encrypted_config");
            let config_json = encrypted_config
                .as_deref()
                .map(|ec| crypto::decrypt(ec, &state.encryption_key))
                .transpose()
                .map_err(|e| {
                    error!(error = %e, "failed to decrypt SMTP config");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "decryption_error",
                        "Failed to decrypt SMTP config",
                    )
                })?
                .ok_or_else(|| {
                    api_err(
                        StatusCode::BAD_REQUEST,
                        "invalid_state",
                        "Email channel has no SMTP config",
                    )
                })?;

            let smtp_config: SmtpConfig = serde_json::from_str(&config_json).map_err(|e| {
                error!(error = %e, "failed to deserialize SMTP config");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "deserialization_error",
                    "Failed to parse SMTP config",
                )
            })?;

            crate::notification_dispatch::send_test_email(&smtp_config).await
        }
        _ => {
            let encrypted_url: Option<String> = row.get("encrypted_url");
            let encrypted_secret: Option<String> = row.get("encrypted_secret");

            let url = encrypted_url
                .as_deref()
                .map(|eu| crypto::decrypt(eu, &state.encryption_key))
                .transpose()
                .map_err(|e| {
                    error!(error = %e, "failed to decrypt notification channel URL");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "decryption_error",
                        "Failed to decrypt channel URL",
                    )
                })?
                .ok_or_else(|| {
                    api_err(
                        StatusCode::BAD_REQUEST,
                        "invalid_state",
                        "Channel has no URL configured",
                    )
                })?;

            let secret = encrypted_secret
                .as_deref()
                .map(|es| crypto::decrypt(es, &state.encryption_key))
                .transpose()
                .map_err(|e| {
                    error!(error = %e, "failed to decrypt notification channel secret");
                    api_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "decryption_error",
                        "Failed to decrypt channel secret",
                    )
                })?;

            if channel_type == NotificationChannelType::Slack {
                let mentions = parse_slack_mentions(
                    row.try_get::<Option<String>, _>("slack_mentions_json")
                        .ok()
                        .flatten()
                        .as_deref(),
                );
                crate::notification_dispatch::send_slack_test(
                    &url,
                    secret.as_deref(),
                    &mentions,
                    &auth.0.email,
                )
                .await
            } else {
                crate::notification_dispatch::send_notification(
                    &url,
                    secret.as_deref(),
                    channel_type,
                    &crate::notification_dispatch::test_payload(),
                )
                .await
            }
        }
    };

    match result {
        Ok(()) => {
            info!(channel_id = %id, "test notification sent successfully");
            Ok(Json(TestNotificationChannelResponse {
                success: true,
                error: None,
            }))
        }
        Err(e) => {
            warn!(channel_id = %id, error = %e, "test notification failed");
            Ok(Json(TestNotificationChannelResponse {
                success: false,
                error: Some(e.to_string()),
            }))
        }
    }
}

/// `GET /v1/settings/notification-channels/{id}/deliveries` — list delivery history.
pub async fn list_deliveries(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<ListNotificationDeliveriesResponse> {
    check_permission(&state.enforcer, &auth.0.role, "instance_settings", "read").await?;

    let pool = &state.db;

    // Verify channel exists
    let exists =
        sqlx::query_scalar::<_, i32>("SELECT COUNT(*) FROM notification_channels WHERE id = ?1")
            .bind(&id)
            .fetch_one(pool)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to check notification channel existence");
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "store_error",
                    "Failed to check channel",
                )
            })?;

    if exists == 0 {
        return Err(api_err(
            StatusCode::NOT_FOUND,
            "not_found",
            "Notification channel not found",
        ));
    }

    let rows = sqlx::query(
        "SELECT * FROM notification_deliveries WHERE channel_id = ?1 ORDER BY created_at DESC LIMIT 100",
    )
    .bind(&id)
    .fetch_all(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to list notification deliveries");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list deliveries",
        )
    })?;

    let total = rows.len() as i64;
    let deliveries = rows.iter().map(row_to_delivery).collect();

    Ok(Json(ListNotificationDeliveriesResponse {
        deliveries,
        total,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn channel_row(
        encrypted_url: Option<String>,
        encrypted_config: Option<String>,
    ) -> sqlx::sqlite::SqliteRow {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "SELECT 'c1' AS id, 'Alerts' AS name, 'email' AS channel_type, 1 AS enabled, \
             NULL AS event_filter_json, NULL AS project_id, ?1 AS encrypted_url, \
             NULL AS encrypted_secret, ?2 AS encrypted_config, NULL AS created_by, \
             0 AS created_at, 0 AS updated_at",
        )
        .bind(encrypted_url)
        .bind(encrypted_config)
        .fetch_one(&pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn channel_detail_shows_where_alerts_go_without_secrets() {
        let key = vec![7u8; 32];
        let config = SmtpConfig {
            host: "smtp.example.com".to_string(),
            port: 587,
            username: "ci".to_string(),
            password: "hunter2".to_string(),
            tls_mode: oore_contract::SmtpTlsMode::StartTls,
            from_address: "ci@example.com".to_string(),
            recipients: vec!["team@example.com".to_string()],
        };
        let row = channel_row(
            Some(crypto::encrypt("https://hooks.example.com/services/T0/B0/secret", &key).unwrap()),
            Some(crypto::encrypt(&serde_json::to_string(&config).unwrap(), &key).unwrap()),
        )
        .await;

        let channel = row_to_channel_detail(&row, &key);
        assert_eq!(channel.url_host.as_deref(), Some("hooks.example.com"));
        let summary = channel.smtp_summary.unwrap();
        assert_eq!(summary.host, "smtp.example.com");
        assert_eq!(summary.recipients, vec!["team@example.com"]);
        let json = serde_json::to_string(&row_to_channel_detail(&row, &key)).unwrap();
        assert!(!json.contains("hunter2"));
        assert!(!json.contains("/services/"));

        assert!(row_to_channel(&row).smtp_summary.is_none());
    }

    fn mention(identity: &str, member_id: &str) -> SlackMention {
        SlackMention {
            identity: identity.to_string(),
            member_id: member_id.to_string(),
        }
    }

    #[test]
    fn slack_channel_ids_are_checked() {
        let slack = NotificationChannelType::Slack;
        assert_eq!(
            validate_slack_channel_id(slack, Some(" C0123ABCD ")).unwrap(),
            Some("C0123ABCD".to_string())
        );
        assert_eq!(validate_slack_channel_id(slack, Some("")).unwrap(), None);
        assert!(validate_slack_channel_id(slack, Some("#releases")).is_err());
        assert!(validate_slack_channel_id(slack, Some("U0123ABCD")).is_err());
        assert!(
            validate_slack_channel_id(NotificationChannelType::Webhook, Some("C0123ABCD")).is_err()
        );
    }

    #[test]
    fn slack_mentions_are_normalized_and_checked() {
        let slack = NotificationChannelType::Slack;
        let stored = validate_slack_mentions(
            slack,
            &[
                mention(" Dev@Example.com ", "U0123ABCD"),
                mention("octocat", " W0OCTO "),
                mention("ÉLODIE+a=b,c@example.com", "U0ELO"),
            ],
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            parse_slack_mentions(Some(&stored)),
            [
                mention("dev@example.com", "U0123ABCD"),
                mention("octocat", "W0OCTO"),
                mention("élodie+a=b,c@example.com", "U0ELO"),
            ]
        );
        assert_eq!(validate_slack_mentions(slack, &[]).unwrap(), None);

        for bad in [
            vec![mention("dev@example.com", "u0123abcd")],
            vec![mention("dev@example.com", "<!channel>")],
            vec![mention("", "U0123ABCD")],
            vec![mention("two words", "U0123ABCD")],
            vec![mention("a", "U0A"), mention("A", "U0B")],
        ] {
            let (status, _) = validate_slack_mentions(slack, &bad).unwrap_err();
            assert_eq!(status, StatusCode::BAD_REQUEST);
        }
        let (status, _) =
            validate_slack_mentions(NotificationChannelType::Webhook, &[mention("a", "U0A")])
                .unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
}
