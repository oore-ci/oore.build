use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use oore_contract::{
    ApiError, CreateServiceAccountRequest, CreateServiceAccountResponse, InviteUserRequest,
    InviteUserResponse, ListUsersResponse, OkResponse, ReEnableUserResponse, UpdateUserRoleRequest,
    UpdateUserRoleResponse, User, UserKind, UserProfileResponse,
};
use serde::Deserialize;
use sqlx::{QueryBuilder, Row, Sqlite};
use tracing::{error, info};
use uuid::Uuid;

use crate::AppState;
use crate::extractors::AuthUser;
use crate::rbac::check_permission;
use crate::store::write_audit_log;
use crate::util::{api_err, now_unix};

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

// ── Helpers ──────────────────────────────────────────────────────

fn row_to_user(row: &sqlx::sqlite::SqliteRow) -> User {
    User {
        id: row.get("id"),
        email: row.get("email"),
        display_name: row.get("display_name"),
        role: row.get("role"),
        status: row.get("status"),
        avatar_url: row.get("avatar_url"),
        kind: UserKind::from_db(row.get::<String, _>("kind").as_str()),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    }
}

async fn fetch_user_by_id(
    state: &AppState,
    user_id: &str,
) -> Result<User, (StatusCode, Json<ApiError>)> {
    let pool = &state.db;

    let row = sqlx::query(
        "SELECT id, email, display_name, role, status, avatar_url, kind, created_at, updated_at \
         FROM users WHERE id = ?1",
    )
    .bind(user_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to fetch user");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to fetch user",
        )
    })?
    .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "user_not_found", "User not found"))?;

    Ok(row_to_user(&row))
}

// ── Handlers ─────────────────────────────────────────────────────

/// `GET /v1/users/me` — current user profile.
pub async fn get_me(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> ApiResult<UserProfileResponse> {
    let user = fetch_user_by_id(&state, &auth.0.user_id).await?;
    Ok(Json(UserProfileResponse { user }))
}

#[derive(Debug, Deserialize)]
pub struct ListUsersQuery {
    pub q: Option<String>,
    pub sort: Option<String>,
    pub direction: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub kind: Option<UserKind>,
}

/// `GET /v1/users` — list users (owner/admin only).
pub async fn list_users(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Query(params): Query<ListUsersQuery>,
) -> ApiResult<ListUsersResponse> {
    check_permission(&state.enforcer, &auth.0.role, "users", "read").await?;

    let pool = &state.db;

    let limit = params.limit.unwrap_or(20).clamp(1, 100);
    let offset = params.offset.unwrap_or(0).max(0);
    let search = params.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    let order = match params.sort.as_deref() {
        Some("email") => "email",
        Some("role") => "role",
        Some("status") => "status",
        _ => "created_at",
    };
    let direction = if params.direction.as_deref() == Some("asc") {
        "ASC"
    } else {
        "DESC"
    };

    let mut count = QueryBuilder::<Sqlite>::new("SELECT COUNT(*) FROM users WHERE 1 = 1");
    push_user_filters(&mut count, search, params.kind);
    let total: i64 = count
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to count users");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to list users",
            )
        })?;

    let mut query = QueryBuilder::<Sqlite>::new(
        "SELECT id, email, display_name, role, status, avatar_url, kind, created_at, updated_at FROM users WHERE 1 = 1",
    );
    push_user_filters(&mut query, search, params.kind);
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
        error!(error = %e, "failed to list users");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to list users",
        )
    })?;

    let users = rows.iter().map(row_to_user).collect();

    Ok(Json(ListUsersResponse { users, total }))
}

fn push_user_filters(
    query: &mut QueryBuilder<Sqlite>,
    search: Option<&str>,
    kind: Option<UserKind>,
) {
    if let Some(search) = search {
        query
            .push(" AND lower(email || ' ' || COALESCE(display_name, '') || ' ' || role || ' ' || status) LIKE ")
            .push_bind(format!("%{}%", search.to_lowercase()));
    }
    if let Some(kind) = kind {
        query.push(" AND kind = ").push_bind(kind.as_str());
    }
}

/// Longest service account name.
const SERVICE_ACCOUNT_NAME_MAX: usize = 64;

/// The placeholder address a service account gets. `.invalid` is reserved,
/// so no identity provider or mail server will ever use it.
pub(crate) fn service_account_email(id: &str) -> String {
    format!("service-account+{id}@oore.invalid")
}

/// `POST /v1/service-accounts` — create a service account (owner/admin).
pub async fn create_service_account(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<CreateServiceAccountRequest>,
) -> Result<(StatusCode, Json<CreateServiceAccountResponse>), (StatusCode, Json<ApiError>)> {
    check_permission(&state.enforcer, &auth.0.role, "users", "write").await?;
    auth.require_admin_or_above()?;

    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > SERVICE_ACCOUNT_NAME_MAX {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_name",
            format!(
                "Give the service account a name of 1 to {SERVICE_ACCOUNT_NAME_MAX} characters"
            ),
        ));
    }
    let role = req.role.as_str();
    if !matches!(role, "admin" | "developer" | "qa_viewer") {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_role",
            "Role must be admin, developer, or qa_viewer",
        ));
    }
    if role == "admin" {
        auth.require_owner()?;
    }

    let pool = &state.db;
    let taken: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM users WHERE kind = 'service' AND lower(display_name) = lower(?1)",
    )
    .bind(name)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to check service account name");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to create service account",
        )
    })?;
    if taken > 0 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "service_account_exists",
            format!("A service account named {name} already exists"),
        ));
    }

    let id = Uuid::new_v4().to_string();
    let now = now_unix();
    sqlx::query(
        "INSERT INTO users (id, email, oidc_subject, display_name, role, status, kind, invited_by, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', 'service', ?6, ?7, ?7)",
    )
    .bind(&id)
    .bind(service_account_email(&id))
    .bind(format!("service-account:{id}"))
    .bind(name)
    .bind(role)
    .bind(&auth.0.user_id)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to create service account");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to create service account",
        )
    })?;

    let details = serde_json::json!({ "name": name, "role": role }).to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "service_account_created",
        "user",
        Some(&id),
        Some(&details),
    )
    .await;
    info!(user_id = %id, role = %role, "service account created");

    let user = fetch_user_by_id(&state, &id).await?;
    Ok((
        StatusCode::CREATED,
        Json(CreateServiceAccountResponse { user }),
    ))
}

/// `POST /v1/users/invite` — invite a user (owner/admin only).
pub async fn invite_user(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<InviteUserRequest>,
) -> Result<(StatusCode, Json<InviteUserResponse>), (StatusCode, Json<ApiError>)> {
    check_permission(&state.enforcer, &auth.0.role, "users", "invite").await?;

    // Validate email
    if req.email.is_empty() || !req.email.contains('@') || req.email.len() > 256 {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_email",
            "Invalid email address",
        ));
    }

    // Validate role — cannot invite as owner
    let role = req.role.as_str();
    if !matches!(role, "admin" | "developer" | "qa_viewer") {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_role",
            "Role must be admin, developer, or qa_viewer",
        ));
    }

    let pool = &state.db;

    // Check for duplicate email
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE email = ?1")
        .bind(&req.email)
        .fetch_one(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to check duplicate email");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to check user",
            )
        })?;

    if count > 0 {
        return Err(api_err(
            StatusCode::CONFLICT,
            "email_exists",
            "A user with this email already exists",
        ));
    }

    let user_id = Uuid::new_v4().to_string();
    let now = now_unix();

    sqlx::query(
        "INSERT INTO users (id, email, oidc_subject, display_name, role, status, invited_by, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, 'invited', ?6, ?7, ?7)",
    )
    .bind(&user_id)
    .bind(&req.email)
    .bind(format!("pending-{user_id}")) // placeholder oidc_subject until first login
    .bind(&req.email)
    .bind(role)
    .bind(&auth.0.user_id)
    .bind(now)
    .execute(pool)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to insert invited user");
        api_err(StatusCode::INTERNAL_SERVER_ERROR, "store_error", "Failed to create user")
    })?;

    let details = serde_json::json!({
        "email": req.email,
        "role": role,
        "invited_by": auth.0.email,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "user_invited",
        "user",
        Some(&user_id),
        Some(&details),
    )
    .await;

    info!(email = %req.email, role = %role, invited_by = %auth.0.email, "user invited");

    let user = User {
        id: user_id,
        email: req.email,
        display_name: None,
        role: role.to_string(),
        status: "invited".to_string(),
        avatar_url: None,
        kind: UserKind::Person,
        created_at: now,
        updated_at: now,
    };

    Ok((StatusCode::CREATED, Json(InviteUserResponse { user })))
}

/// `PATCH /v1/users/{user_id}/role` — change a user's role (owner/admin only).
pub async fn update_user_role(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(user_id): Path<String>,
    Json(req): Json<UpdateUserRoleRequest>,
) -> ApiResult<UpdateUserRoleResponse> {
    check_permission(&state.enforcer, &auth.0.role, "users", "write").await?;

    let role = req.role.as_str();
    if !matches!(role, "admin" | "developer" | "qa_viewer") {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "invalid_role",
            "Role must be admin, developer, or qa_viewer",
        ));
    }

    // Only the owner can promote users to admin
    if role == "admin" {
        auth.require_owner()?;
    }

    let pool = &state.db;

    // Check target user exists and isn't the owner
    let target_role: Option<String> = sqlx::query_scalar("SELECT role FROM users WHERE id = ?1")
        .bind(&user_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to look up user");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to look up user",
            )
        })?;

    let current_role = target_role
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "user_not_found", "User not found"))?;

    if current_role == "owner" {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "cannot_change_owner",
            "The owner role cannot be changed",
        ));
    }

    // Only the owner can modify admin users
    if current_role == "admin" {
        auth.require_owner()?;
    }

    let now = now_unix();
    sqlx::query("UPDATE users SET role = ?1, updated_at = ?2 WHERE id = ?3")
        .bind(role)
        .bind(now)
        .bind(&user_id)
        .execute(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to update user role");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to update user role",
            )
        })?;

    let details = serde_json::json!({
        "from_role": current_role,
        "to_role": role,
        "changed_by": auth.0.email,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "role_changed",
        "user",
        Some(&user_id),
        Some(&details),
    )
    .await;

    info!(user_id = %user_id, from = %current_role, to = %role, "user role changed");
    let user = fetch_user_by_id(&state, &user_id).await?;
    Ok(Json(UpdateUserRoleResponse { user }))
}

/// `DELETE /v1/users/{user_id}` — soft-delete (disable) a user (owner/admin only).
pub async fn delete_user(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(user_id): Path<String>,
) -> ApiResult<OkResponse> {
    check_permission(&state.enforcer, &auth.0.role, "users", "delete").await?;

    // Cannot delete yourself
    if auth.0.user_id == user_id {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "cannot_delete_self",
            "You cannot disable your own account",
        ));
    }

    let pool = &state.db;

    // Check target user exists and isn't the owner
    let target_role: Option<String> = sqlx::query_scalar("SELECT role FROM users WHERE id = ?1")
        .bind(&user_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to look up user");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to look up user",
            )
        })?;

    let current_role = target_role
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "user_not_found", "User not found"))?;

    if current_role == "owner" {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "cannot_delete_owner",
            "The owner account cannot be disabled",
        ));
    }

    // Only the owner can disable admin users
    if current_role == "admin" {
        auth.require_owner()?;
    }

    let now = now_unix();
    let mut transaction = pool.begin().await.map_err(|e| {
        error!(error = %e, "failed to begin user disable transaction");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to disable user",
        )
    })?;
    sqlx::query("UPDATE users SET status = 'disabled', updated_at = ?1 WHERE id = ?2")
        .bind(now)
        .bind(&user_id)
        .execute(&mut *transaction)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to disable user");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to disable user",
            )
        })?;

    let revoked_tokens = sqlx::query(
        "UPDATE api_tokens SET revoked_at = ?1 WHERE created_by = ?2 AND revoked_at IS NULL",
    )
    .bind(now)
    .bind(&user_id)
    .execute(&mut *transaction)
    .await
    .map_err(|e| {
        error!(error = %e, "failed to revoke user API tokens");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to disable user",
        )
    })?
    .rows_affected();

    let revoked_sessions = sqlx::query("DELETE FROM sessions WHERE user_id = ?1")
        .bind(&user_id)
        .execute(&mut *transaction)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to revoke user sessions");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to disable user",
            )
        })?
        .rows_affected();

    transaction.commit().await.map_err(|e| {
        error!(error = %e, "failed to commit user disable transaction");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "store_error",
            "Failed to disable user",
        )
    })?;

    let details = serde_json::json!({
        "disabled_by": auth.0.email,
        "revoked_api_tokens": revoked_tokens,
        "revoked_sessions": revoked_sessions,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "user_disabled",
        "user",
        Some(&user_id),
        Some(&details),
    )
    .await;

    info!(user_id = %user_id, disabled_by = %auth.0.email, "user disabled");

    Ok(Json(OkResponse { ok: true }))
}

/// `POST /v1/users/{user_id}/enable` — re-enable a disabled user (owner/admin only).
pub async fn re_enable_user(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(user_id): Path<String>,
) -> ApiResult<ReEnableUserResponse> {
    check_permission(&state.enforcer, &auth.0.role, "users", "enable").await?;

    // Cannot enable yourself
    if auth.0.user_id == user_id {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "cannot_enable_self",
            "You cannot re-enable your own account",
        ));
    }

    let pool = &state.db;

    // Check target user exists, get role and status
    let row = sqlx::query("SELECT role, status FROM users WHERE id = ?1")
        .bind(&user_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to look up user");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to look up user",
            )
        })?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "user_not_found", "User not found"))?;

    let current_role: String = row.get("role");
    let current_status: String = row.get("status");

    // Cannot enable the owner
    if current_role == "owner" {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "cannot_enable_owner",
            "The owner account cannot be re-enabled this way",
        ));
    }

    // Only owner can re-enable admin users
    if current_role == "admin" {
        auth.require_owner()?;
    }

    // Target must be disabled
    if current_status != "disabled" {
        return Err(api_err(
            StatusCode::CONFLICT,
            "not_disabled",
            "User is not currently disabled",
        ));
    }

    let now = now_unix();
    sqlx::query("UPDATE users SET status = 'active', updated_at = ?1 WHERE id = ?2")
        .bind(now)
        .bind(&user_id)
        .execute(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to enable user");
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "store_error",
                "Failed to enable user",
            )
        })?;

    let details = serde_json::json!({
        "enabled_by": auth.0.email,
    })
    .to_string();
    let _ = write_audit_log(
        pool,
        Some(&auth.0.user_id),
        "user_enabled",
        "user",
        Some(&user_id),
        Some(&details),
    )
    .await;

    info!(user_id = %user_id, enabled_by = %auth.0.email, "user re-enabled");
    let user = fetch_user_by_id(&state, &user_id).await?;
    Ok(Json(ReEnableUserResponse { user }))
}

#[cfg(test)]
mod service_account_tests {
    use serde_json::{Value, json};
    use sqlx::SqlitePool;

    struct Daemon {
        base: String,
        owner: String,
        developer: String,
        pool: SqlitePool,
        client: reqwest::Client,
        _dir: tempfile::TempDir,
    }

    impl Daemon {
        async fn call(&self, method: &str, token: &str, path: &str, body: Value) -> (u16, Value) {
            let url = format!("{}{path}", self.base);
            let request = match method {
                "GET" => self.client.get(url),
                "POST" => self.client.post(url).json(&body),
                "PATCH" => self.client.patch(url).json(&body),
                "DELETE" => self.client.delete(url),
                _ => unreachable!(),
            };
            let response = request.bearer_auth(token).send().await.unwrap();
            let status = response.status().as_u16();
            (status, response.json().await.unwrap_or(Value::Null))
        }
    }

    async fn daemon() -> Daemon {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::SetupStore::connect(dir.path().join("data/oore.db"))
            .await
            .unwrap();
        let pool = store.pool().clone();
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('own', 'owner@example.com', 'own', 'owner', 0, 0), \
                    ('dev', 'dev@example.com', 'dev', 'developer', 0, 0)",
            "INSERT INTO projects (id, name, created_by, created_at, updated_at) \
             VALUES ('p1', 'Kite', 'own', 0, 0), ('p2', 'Coin', 'own', 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        let sessions = crate::session::SessionStore::new(pool.clone());
        let owner = sessions.create_session("own", 3600).await.unwrap();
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
            owner,
            developer,
            pool,
            client: reqwest::Client::new(),
            _dir: dir,
        }
    }

    fn project_ids(list: &Value) -> Vec<String> {
        let mut ids: Vec<String> = list["projects"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["id"].as_str().unwrap().to_string())
            .collect();
        ids.sort();
        ids
    }

    #[tokio::test]
    async fn a_service_account_owns_tokens_that_act_as_it() {
        let d = daemon().await;

        // Only owners and admins make service accounts.
        let (status, _) = d
            .call(
                "POST",
                &d.developer,
                "/v1/service-accounts",
                json!({"name": "deploy-bot", "role": "developer"}),
            )
            .await;
        assert_eq!(status, 403);

        let (status, created) = d
            .call(
                "POST",
                &d.owner,
                "/v1/service-accounts",
                json!({"name": "deploy-bot", "role": "developer"}),
            )
            .await;
        assert_eq!(status, 201, "{created}");
        let account = created["user"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["user"]["kind"], "service");
        assert_eq!(created["user"]["display_name"], "deploy-bot");

        // Names are unique among service accounts.
        let (status, _) = d
            .call(
                "POST",
                &d.owner,
                "/v1/service-accounts",
                json!({"name": "Deploy-Bot", "role": "qa_viewer"}),
            )
            .await;
        assert_eq!(status, 409);

        // Users can be listed by kind.
        let (_, people) = d
            .call("GET", &d.owner, "/v1/users?kind=person", json!({}))
            .await;
        assert_eq!(people["total"], 2);
        let (_, services) = d
            .call("GET", &d.owner, "/v1/users?kind=service", json!({}))
            .await;
        assert_eq!(services["total"], 1);
        assert_eq!(services["users"][0]["id"], account.as_str());

        // Give it one app.
        sqlx::query(
            "INSERT INTO project_members (id, project_id, user_id, role, created_by, created_at, updated_at) \
             VALUES ('m1', 'p1', ?1, 'developer', 'own', 0, 0)",
        )
        .bind(&account)
        .execute(&d.pool)
        .await
        .unwrap();

        // Its token cannot outrank it.
        let (status, _) = d
            .call(
                "POST",
                &d.owner,
                "/v1/api-tokens",
                json!({"name": "ci", "role": "admin", "service_account_id": account}),
            )
            .await;
        assert_eq!(status, 400);
        // A developer cannot make tokens for it.
        let (status, _) = d
            .call(
                "POST",
                &d.developer,
                "/v1/api-tokens",
                json!({"name": "ci", "role": "developer", "service_account_id": account}),
            )
            .await;
        assert_eq!(status, 403);

        let (status, token) = d
            .call(
                "POST",
                &d.owner,
                "/v1/api-tokens",
                json!({"name": "ci", "role": "developer", "service_account_id": account}),
            )
            .await;
        assert_eq!(status, 200, "{token}");
        let token = token["token"].as_str().unwrap().to_string();

        // The token acts as the service account and sees only its app.
        let (status, me) = d.call("GET", &token, "/v1/users/me", json!({})).await;
        assert_eq!(status, 200, "{me}");
        assert_eq!(me["user"]["id"], account.as_str());
        assert_eq!(me["user"]["kind"], "service");
        let (status, projects) = d.call("GET", &token, "/v1/projects", json!({})).await;
        assert_eq!(status, 200, "{projects}");
        assert_eq!(project_ids(&projects), vec!["p1".to_string()]);

        // The token list says whose token it is and who made it.
        let (_, tokens) = d.call("GET", &d.owner, "/v1/api-tokens", json!({})).await;
        let listed = &tokens["tokens"][0];
        assert_eq!(listed["service_account"], true);
        assert_eq!(listed["created_by"], account.as_str());
        assert_eq!(listed["created_by_email"], "deploy-bot");
        assert_eq!(listed["issued_by_email"], "owner@example.com");

        // The audit log names the account as a service account.
        crate::store::write_audit_log(&d.pool, Some(&account), "test_action", "test", None, None)
            .await
            .unwrap();
        let (_, log) = d.call("GET", &d.owner, "/v1/audit-logs", json!({})).await;
        let entry = log["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["action"] == "test_action")
            .unwrap_or_else(|| panic!("{log}"));
        assert_eq!(entry["actor_kind"], "service");
        assert_eq!(entry["actor_name"], "deploy-bot");

        // Disabling the account stops its tokens at once.
        let (status, _) = d
            .call(
                "DELETE",
                &d.owner,
                &format!("/v1/users/{account}"),
                json!({}),
            )
            .await;
        assert_eq!(status, 200);
        let (status, _) = d.call("GET", &token, "/v1/users/me", json!({})).await;
        assert_eq!(status, 401);
        let (status, _) = d
            .call(
                "POST",
                &d.owner,
                "/v1/api-tokens",
                json!({"name": "again", "role": "developer", "service_account_id": account}),
            )
            .await;
        assert_eq!(status, 409);
    }

    #[tokio::test]
    async fn a_service_account_cannot_sign_in() {
        let d = daemon().await;
        let (_, created) = d
            .call(
                "POST",
                &d.owner,
                "/v1/service-accounts",
                json!({"name": "bot", "role": "qa_viewer"}),
            )
            .await;
        let account = created["user"]["id"].as_str().unwrap().to_string();
        assert!(
            created["user"]["email"]
                .as_str()
                .unwrap()
                .ends_with("@oore.invalid")
        );

        // Even a session row made behind the daemon's back is not honoured.
        let sessions = crate::session::SessionStore::new(d.pool.clone());
        let session = sessions.create_session(&account, 3600).await.unwrap();
        let (status, _) = d.call("GET", &session, "/v1/users/me", json!({})).await;
        assert_eq!(status, 401);

        // Only the owner makes admin service accounts.
        sqlx::query("UPDATE users SET role = 'admin' WHERE id = 'dev'")
            .execute(&d.pool)
            .await
            .unwrap();
        let (status, _) = d
            .call(
                "POST",
                &d.developer,
                "/v1/service-accounts",
                json!({"name": "admin-bot", "role": "admin"}),
            )
            .await;
        assert_eq!(status, 403);
        let (status, _) = d
            .call(
                "POST",
                &d.developer,
                "/v1/service-accounts",
                json!({"name": "dev-bot", "role": "developer"}),
            )
            .await;
        assert_eq!(status, 201);
    }
}
