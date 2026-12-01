//! "Ask a person first": a gated call waits, runs once on approval, and
//! never runs with more than the approver could do.

use serde_json::{Value, json};
use sqlx::SqlitePool;

struct Daemon {
    base: String,
    admin: String,
    /// A developer who is only a viewer of app p1.
    viewer: String,
    pool: SqlitePool,
    client: reqwest::Client,
    _dir: tempfile::TempDir,
}

struct Answer {
    status: u16,
    location: Option<String>,
    body: Value,
}

impl Daemon {
    async fn get(&self, token: &str, path: &str) -> (u16, Value) {
        let response = self
            .client
            .get(format!("{}{path}", self.base))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn post(&self, token: &str, path: &str, body: Value) -> Answer {
        self.post_with_key(token, path, body, None).await
    }

    async fn post_with_key(
        &self,
        token: &str,
        path: &str,
        body: Value,
        key: Option<&str>,
    ) -> Answer {
        let mut request = self
            .client
            .post(format!("{}{path}", self.base))
            .bearer_auth(token)
            .json(&body);
        if let Some(key) = key {
            request = request.header("Idempotency-Key", key);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let location = response
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        Answer {
            status,
            location,
            body: response.json().await.unwrap_or(Value::Null),
        }
    }

    /// A token of the admin that holds `build` and must ask first for it.
    async fn gated_token(&self) -> (String, String) {
        let created = self
            .post(
                &self.admin,
                "/v1/api-tokens",
                json!({"name": "agent", "role": "admin", "abilities": ["build"], "approval_abilities": ["build"]}),
            )
            .await;
        assert_eq!(created.status, 200, "{}", created.body);
        assert_eq!(created.body["approval_abilities"], json!(["build"]));
        (
            created.body["token"].as_str().unwrap().to_string(),
            created.body["id"].as_str().unwrap().to_string(),
        )
    }

    async fn build_status(&self, id: &str) -> String {
        sqlx::query_scalar("SELECT status FROM builds WHERE id = ?1")
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn audit_actions(&self) -> Vec<(String, Option<String>)> {
        sqlx::query_as("SELECT action, token_name FROM audit_logs ORDER BY id")
            .fetch_all(&self.pool)
            .await
            .unwrap()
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
         VALUES ('adm', 'admin@example.com', 'adm', 'admin', 0, 0), \
                ('dev', 'dev@example.com', 'dev', 'developer', 0, 0)",
        "INSERT INTO projects (id, name, created_by, created_at, updated_at) \
         VALUES ('p1', 'Kite', 'adm', 0, 0)",
        "INSERT INTO project_members (id, project_id, user_id, role, created_by, created_at, updated_at) \
         VALUES ('m1', 'p1', 'dev', 'viewer', 'adm', 0, 0)",
        "INSERT INTO pipelines (id, project_id, name, created_at, updated_at) \
         VALUES ('pl1', 'p1', 'Android', 0, 0)",
        "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, \
           queued_at, created_at, updated_at) \
         VALUES ('b1', 'p1', 'pl1', 1, 'running', 'manual', 0, 0, 0), \
                ('b2', 'p1', 'pl1', 2, 'running', 'manual', 0, 0, 0)",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let sessions = crate::session::SessionStore::new(pool.clone());
    let admin = sessions.create_session("adm", 3600).await.unwrap();
    let viewer = sessions.create_session("dev", 3600).await.unwrap();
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
        viewer,
        pool,
        client: reqwest::Client::new(),
        _dir: dir,
    }
}

#[tokio::test]
async fn a_gated_call_waits_and_runs_once_when_approved() {
    let d = daemon().await;
    let (token, token_id) = d.gated_token().await;

    let held = d.post(&token, "/v1/builds/b1/cancel", json!({})).await;
    assert_eq!(held.status, 202, "{}", held.body);
    let id = held.body["id"].as_str().unwrap().to_string();
    assert_eq!(held.body["status"], json!("pending"));
    assert_eq!(held.body["ability"], json!("build"));
    assert_eq!(held.body["method"], json!("POST"));
    assert_eq!(held.body["path"], json!("/v1/builds/b1/cancel"));
    assert_eq!(held.body["summary"], json!("Cancel a build"));
    assert_eq!(held.body["token_id"], json!(token_id));
    assert_eq!(held.body["token_name"], json!("agent"));
    assert_eq!(held.body["project_id"], json!("p1"));
    assert_eq!(
        held.location.as_deref(),
        Some(format!("/v1/approval-requests/{id}").as_str())
    );
    // Nothing ran.
    assert_eq!(d.build_status("b1").await, "running");

    // Reads are never gated, and the token reads its own request.
    assert_eq!(d.get(&token, "/v1/builds/b1").await.0, 200);
    let (status, own) = d.get(&token, &format!("/v1/approval-requests/{id}")).await;
    assert_eq!(status, 200, "{own}");
    assert_eq!(own["status"], json!("pending"));
    let (_, list) = d.get(&token, "/v1/approval-requests").await;
    assert_eq!(list["total"], json!(1));

    // A token, even the admin's own, cannot approve.
    let by_token = d
        .post(
            &token,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(by_token.status, 403, "{}", by_token.body);
    assert_eq!(by_token.body["code"], json!("approval_needs_person"));

    // The admin lists it as waiting and may decide.
    let (_, list) = d
        .get(&d.admin, "/v1/approval-requests?status=pending")
        .await;
    assert_eq!(list["approval_requests"][0]["id"], json!(id));
    assert_eq!(list["approval_requests"][0]["can_decide"], json!(true));

    let approved = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(approved.status, 200, "{}", approved.body);
    assert_eq!(approved.body["status"], json!("approved"));
    assert_eq!(approved.body["result"]["status"], json!(200));
    assert_eq!(
        approved.body["decided_by_email"],
        json!("admin@example.com")
    );
    assert_eq!(d.build_status("b1").await, "canceled");

    // It runs once.
    let again = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(again.status, 409);
    assert_eq!(again.body["code"], json!("approval_request_not_pending"));

    // The token reads the answer.
    let (_, own) = d.get(&token, &format!("/v1/approval-requests/{id}")).await;
    assert_eq!(own["status"], json!("approved"));
    assert_eq!(own["result"]["status"], json!(200));

    // Who asked, who approved, and the call itself, done as the token.
    let actions = d.audit_actions().await;
    let find = |action: &str| actions.iter().find(|(a, _)| a == action).cloned();
    assert_eq!(
        find("approval_request_created").unwrap().1.as_deref(),
        Some("agent")
    );
    assert_eq!(find("approval_request_approved").unwrap().1, None);
    assert_eq!(find("build_canceled").unwrap().1.as_deref(), Some("agent"));
}

#[tokio::test]
async fn denied_and_expired_requests_never_run() {
    let d = daemon().await;
    let (token, _) = d.gated_token().await;

    let held = d.post(&token, "/v1/builds/b1/cancel", json!({})).await;
    let id = held.body["id"].as_str().unwrap().to_string();
    let denied = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/deny"),
            json!({}),
        )
        .await;
    assert_eq!(denied.status, 200, "{}", denied.body);
    assert_eq!(denied.body["status"], json!("denied"));
    let late = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(late.status, 409);
    assert_eq!(d.build_status("b1").await, "running");

    let held = d.post(&token, "/v1/builds/b2/cancel", json!({})).await;
    let id = held.body["id"].as_str().unwrap().to_string();
    sqlx::query("UPDATE approval_requests SET expires_at = 1 WHERE id = ?1")
        .bind(&id)
        .execute(&d.pool)
        .await
        .unwrap();
    let (_, expired) = d.get(&token, &format!("/v1/approval-requests/{id}")).await;
    assert_eq!(expired["status"], json!("expired"));
    let late = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(late.status, 409);
    assert_eq!(d.build_status("b2").await, "running");
}

#[tokio::test]
async fn a_revoked_token_fails_its_approved_call() {
    let d = daemon().await;
    let (token, token_id) = d.gated_token().await;
    let held = d.post(&token, "/v1/builds/b1/cancel", json!({})).await;
    let id = held.body["id"].as_str().unwrap().to_string();

    let response = d
        .client
        .delete(format!("{}/v1/api-tokens/{token_id}", d.base))
        .bearer_auth(&d.admin)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 200);

    let approved = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(approved.status, 409, "{}", approved.body);
    assert_eq!(approved.body["code"], json!("approval_token_invalid"));
    assert_eq!(d.build_status("b1").await, "running");
    let (_, request) = d
        .get(&d.admin, &format!("/v1/approval-requests/{id}"))
        .await;
    assert_eq!(request["status"], json!("failed"));
}

#[tokio::test]
async fn a_person_without_the_right_cannot_approve() {
    let d = daemon().await;
    let (token, _) = d.gated_token().await;
    let held = d.post(&token, "/v1/builds/b1/cancel", json!({})).await;
    let id = held.body["id"].as_str().unwrap().to_string();

    // A viewer of the app sees the request but may not cancel builds.
    let (status, seen) = d
        .get(&d.viewer, &format!("/v1/approval-requests/{id}"))
        .await;
    assert_eq!(status, 200);
    assert_eq!(seen["can_decide"], json!(false));
    let refused = d
        .post(
            &d.viewer,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(refused.status, 403, "{}", refused.body);
    assert_eq!(refused.body["code"], json!("approval_not_allowed"));
    let refused = d
        .post(
            &d.viewer,
            &format!("/v1/approval-requests/{id}/deny"),
            json!({}),
        )
        .await;
    assert_eq!(refused.status, 403);
    assert_eq!(d.build_status("b1").await, "running");

    // Once a maintainer, they may.
    sqlx::query("UPDATE project_members SET role = 'maintainer' WHERE id = 'm1'")
        .execute(&d.pool)
        .await
        .unwrap();
    let approved = d
        .post(
            &d.viewer,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(approved.status, 200, "{}", approved.body);
    assert_eq!(d.build_status("b1").await, "canceled");
}

#[tokio::test]
async fn gates_are_checked_when_made_and_inherited() {
    let d = daemon().await;
    for (body, code) in [
        (
            json!({"name": "x", "role": "admin", "abilities": ["build"], "approval_abilities": ["read"]}),
            "invalid_approval_abilities",
        ),
        (
            json!({"name": "x", "role": "admin", "abilities": ["build"], "approval_abilities": ["manage"]}),
            "invalid_approval_abilities",
        ),
    ] {
        let refused = d.post(&d.admin, "/v1/api-tokens", body).await;
        assert_eq!(refused.status, 400, "{}", refused.body);
        assert_eq!(refused.body["code"], json!(code));
    }

    // A token with a manage gate makes tokens only after approval, and the
    // child keeps the gate.
    let parent = d
        .post(
            &d.admin,
            "/v1/api-tokens",
            json!({"name": "parent", "role": "admin", "abilities": ["build", "manage"], "approval_abilities": ["build", "manage"]}),
        )
        .await;
    let parent = parent.body["token"].as_str().unwrap().to_string();
    let held = d
        .post(
            &parent,
            "/v1/api-tokens",
            json!({"name": "child", "role": "admin", "abilities": ["build"]}),
        )
        .await;
    assert_eq!(held.status, 202, "{}", held.body);
    assert_eq!(held.body["ability"], json!("manage"));
    assert_eq!(held.body["request_body"]["name"], json!("child"));
    let id = held.body["id"].as_str().unwrap();
    let approved = d
        .post(
            &d.admin,
            &format!("/v1/approval-requests/{id}/approve"),
            json!({}),
        )
        .await;
    assert_eq!(approved.status, 200, "{}", approved.body);
    assert_eq!(approved.body["result"]["status"], json!(200));
    let child = &approved.body["result"]["body"];
    assert_eq!(child["approval_abilities"], json!(["build"]));
}

#[tokio::test]
async fn a_retry_with_the_same_key_finds_the_same_request() {
    let d = daemon().await;
    let (token, _) = d.gated_token().await;
    let first = d
        .post_with_key(&token, "/v1/builds/b1/cancel", json!({}), Some("k-1"))
        .await;
    let second = d
        .post_with_key(&token, "/v1/builds/b1/cancel", json!({}), Some("k-1"))
        .await;
    assert_eq!(first.status, 202);
    assert_eq!(second.status, 202);
    assert_eq!(first.body["id"], second.body["id"]);
    // Without a key, a second call asks again.
    let third = d.post(&token, "/v1/builds/b1/cancel", json!({})).await;
    assert_ne!(third.body["id"], first.body["id"]);
}

#[test]
fn summaries_name_the_call() {
    assert_eq!(
        super::summarize("POST", "/v1/releases/r1/raise", br#"{"fraction":0.5}"#),
        "Raise a store release to 50%"
    );
    assert_eq!(
        super::summarize("POST", "/v1/releases/r1/halt", b""),
        "Halt a store release"
    );
    assert_eq!(
        super::summarize("DELETE", "/v1/projects/p1?x=1", b""),
        "DELETE /v1/projects/p1"
    );
}
