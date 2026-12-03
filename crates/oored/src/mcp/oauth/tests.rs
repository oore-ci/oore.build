//! End-to-end tests of MCP sign-in with OAuth on a real daemon router, with
//! the client's metadata document served from a local test server.

use base64::Engine;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::util::now_unix;

const VERIFIER: &str = "dBjftJeZ4CVP-mJ92K9b3_Q9kx1q0Vq5Hrc8Wf3s1ZpX";
const REDIRECT: &str = "http://localhost:7777/callback";

fn challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

struct Daemon {
    base: String,
    admin: String,
    developer: String,
    pool: SqlitePool,
    client: reqwest::Client,
    client_id: String,
    _dir: tempfile::TempDir,
}

/// Serves `doc` (with `client_id` filled in) at `/client.json` on a local
/// server the metadata fetch is allowed to reach in tests.
async fn client_server(mut doc: Value) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let client_id = format!("{origin}/client.json");
    if doc.get("client_id").is_none() {
        doc["client_id"] = json!(client_id);
    }
    super::allow_origin_for_tests(&origin);
    let app = axum::Router::new().fallback(move || {
        let doc = doc.clone();
        async move { axum::Json(doc) }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    client_id
}

async fn enable(pool: &SqlitePool, on: bool) {
    let _ = sqlx::query(
        "ALTER TABLE instance_preferences ADD COLUMN mcp_enabled INTEGER NOT NULL DEFAULT 0",
    )
    .execute(pool)
    .await;
    sqlx::query(
        "INSERT INTO instance_preferences (id, created_at, updated_at, mcp_enabled) VALUES (1, 0, 0, ?1) \
         ON CONFLICT(id) DO UPDATE SET mcp_enabled = ?1",
    )
    .bind(i64::from(on))
    .execute(pool)
    .await
    .unwrap();
}

async fn daemon() -> Daemon {
    daemon_with(json!({
        "client_name": "Test Chat",
        "client_uri": "https://chat.example.com",
        "redirect_uris": [REDIRECT],
        "token_endpoint_auth_method": "none",
    }))
    .await
}

async fn daemon_with(doc: Value) -> Daemon {
    let dir = tempfile::tempdir().unwrap();
    let store = crate::store::SetupStore::connect(dir.path().join("data/oore.db"))
        .await
        .unwrap();
    let mut setup = store.init_if_missing().await.unwrap();
    setup.setup_state = oore_contract::SetupState::Ready;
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
    enable(&pool, true).await;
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
    let client_id = client_server(doc).await;
    Daemon {
        base,
        admin,
        developer,
        pool,
        client: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap(),
        client_id,
        _dir: dir,
    }
}

impl Daemon {
    fn resource(&self) -> String {
        format!("{}/mcp", self.base)
    }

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

    /// `GET /oauth/authorize` with these parameters, over the defaults.
    async fn authorize(&self, overrides: &[(&str, Option<&str>)]) -> reqwest::Response {
        let resource = self.resource();
        let challenge = challenge(VERIFIER);
        let mut params: Vec<(&str, Option<&str>)> = vec![
            ("response_type", Some("code")),
            ("client_id", Some(&self.client_id)),
            ("redirect_uri", Some(REDIRECT)),
            ("code_challenge", Some(&challenge)),
            ("code_challenge_method", Some("S256")),
            ("state", Some("xyz")),
            ("resource", Some(&resource)),
            ("scope", Some("read build")),
        ];
        for (name, value) in overrides {
            params.retain(|(n, _)| n != name);
            params.push((name, *value));
        }
        let query: Vec<(&str, &str)> = params
            .into_iter()
            .filter_map(|(n, v)| v.map(|v| (n, v)))
            .collect();
        self.client
            .get(format!("{}/oauth/authorize", self.base))
            .query(&query)
            .send()
            .await
            .unwrap()
    }

    /// Starts a sign-in and returns the request id from the consent link.
    async fn start(&self) -> String {
        let response = self.authorize(&[]).await;
        assert_eq!(
            response.status().as_u16(),
            302,
            "{:?}",
            response.text().await
        );
        let location = location(&response);
        let url = url::Url::parse(&location).unwrap();
        assert_eq!(url.path(), "/connect", "{location}");
        url.query_pairs()
            .find(|(k, _)| k == "request")
            .map(|(_, v)| v.to_string())
            .unwrap()
    }

    async fn approve(&self, request: &str, body: Value) -> (u16, Value) {
        self.call(
            "POST",
            Some(&self.admin),
            &format!("/v1/mcp/oauth/requests/{request}/approve"),
            Some(body),
        )
        .await
    }

    /// Approves a fresh request and returns the code.
    async fn code(&self) -> String {
        let request = self.start().await;
        let (status, decision) = self.approve(&request, json!({})).await;
        assert_eq!(status, 200, "{decision}");
        param(decision["redirect_to"].as_str().unwrap(), "code").unwrap()
    }

    async fn exchange(&self, form: &[(&str, &str)]) -> (u16, Value, reqwest::header::HeaderMap) {
        let response = self
            .client
            .post(format!("{}/oauth/token", self.base))
            .form(form)
            .send()
            .await
            .unwrap();
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        (
            status,
            response.json().await.unwrap_or(Value::Null),
            headers,
        )
    }

    async fn redeem(&self, code: &str, verifier: &str) -> (u16, Value) {
        let resource = self.resource();
        let (status, body, _) = self
            .exchange(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", REDIRECT),
                ("client_id", &self.client_id),
                ("code_verifier", verifier),
                ("resource", &resource),
            ])
            .await;
        (status, body)
    }

    async fn mcp_tools(&self, token: Option<&str>) -> reqwest::Response {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"_meta": {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1"},
            "io.modelcontextprotocol/clientCapabilities": {},
        }}});
        let mut request = self
            .client
            .post(format!("{}/mcp", self.base))
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", "2026-07-28")
            .header("mcp-method", "tools/list")
            .json(&body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        request.send().await.unwrap()
    }

    /// Calls one MCP tool and returns its JSON-RPC result.
    async fn mcp_call(&self, token: &str, tool: &str, arguments: Value) -> Value {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
            "name": tool,
            "arguments": arguments,
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "1"},
                "io.modelcontextprotocol/clientCapabilities": {},
            },
        }});
        let response = self
            .client
            .post(format!("{}/mcp", self.base))
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", "2026-07-28")
            .header("mcp-method", "tools/call")
            .header("mcp-name", tool)
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .unwrap();
        let status = response.status();
        let text = response.text().await.unwrap();
        assert!(status.is_success(), "{status}: {text}");
        let reply: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
            text.lines()
                .filter_map(|line| line.strip_prefix("data:"))
                .filter_map(|data| serde_json::from_str::<Value>(data.trim()).ok())
                .find(|value| value.get("id").is_some())
                .unwrap_or_else(|| panic!("no JSON-RPC answer in {text}"))
        });
        reply
            .get("result")
            .cloned()
            .unwrap_or_else(|| panic!("no result: {reply}"))
    }
}

fn location(response: &reqwest::Response) -> String {
    response
        .headers()
        .get("location")
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default()
}

fn param(url: &str, name: &str) -> Option<String> {
    url::Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.to_string())
}

async fn audit_actions(pool: &SqlitePool) -> Vec<String> {
    sqlx::query_scalar("SELECT action FROM audit_logs ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn metadata_documents_and_the_401_challenge() {
    let d = daemon().await;
    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
    ] {
        let (status, prm) = d.call("GET", None, path, None).await;
        assert_eq!(status, 200, "{path}");
        assert_eq!(prm["resource"], json!(d.resource()));
        assert_eq!(prm["authorization_servers"], json!([d.base]));
        assert_eq!(prm["bearer_methods_supported"], json!(["header"]));
    }
    let (status, asm) = d
        .call("GET", None, "/.well-known/oauth-authorization-server", None)
        .await;
    assert_eq!(status, 200);
    assert_eq!(asm["issuer"], json!(d.base));
    assert_eq!(
        asm["authorization_endpoint"],
        json!(format!("{}/oauth/authorize", d.base))
    );
    assert_eq!(
        asm["token_endpoint"],
        json!(format!("{}/oauth/token", d.base))
    );
    assert_eq!(asm["response_types_supported"], json!(["code"]));
    assert_eq!(asm["grant_types_supported"], json!(["authorization_code"]));
    assert_eq!(asm["code_challenge_methods_supported"], json!(["S256"]));
    assert_eq!(
        asm["token_endpoint_auth_methods_supported"],
        json!(["none"])
    );
    assert_eq!(asm["client_id_metadata_document_supported"], json!(true));
    assert_eq!(
        asm["authorization_response_iss_parameter_supported"],
        json!(true)
    );
    assert!(asm.get("registration_endpoint").is_none());

    // No token, or a bad one: 401 naming the metadata.
    let expected = format!(
        "Bearer realm=\"oore\", resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\"",
        d.base
    );
    for token in [None, Some("oore_not-a-token")] {
        let response = d.mcp_tools(token).await;
        assert_eq!(response.status().as_u16(), 401);
        assert_eq!(
            response.headers()["www-authenticate"].to_str().unwrap(),
            expected
        );
    }
    // An ordinary API token still works unchanged.
    let (_, created) = d
        .call(
            "POST",
            Some(&d.admin),
            "/v1/api-tokens",
            Some(json!({"name": "agent", "role": "admin"})),
        )
        .await;
    let response = d.mcp_tools(created["token"].as_str()).await;
    assert_eq!(response.status().as_u16(), 200);

    let (_, meta) = d.call("GET", None, "/v1/meta", None).await;
    assert!(
        meta["features"]
            .as_array()
            .unwrap()
            .contains(&json!("mcp_oauth"))
    );
}

#[tokio::test]
async fn the_whole_flow_gives_a_token_that_works_on_mcp() {
    let d = daemon().await;
    let request = d.start().await;
    // Only the hash of the request id is stored.
    let stored: String = sqlx::query_scalar("SELECT request_hash FROM mcp_oauth_requests")
        .fetch_one(&d.pool)
        .await
        .unwrap();
    assert_eq!(stored, crate::token::hash_token(&request));

    let (status, summary) = d
        .call(
            "GET",
            Some(&d.admin),
            &format!("/v1/mcp/oauth/requests/{request}"),
            None,
        )
        .await;
    assert_eq!(status, 200, "{summary}");
    assert_eq!(summary["client_name"], json!("Test Chat"));
    assert_eq!(summary["client_id"], json!(d.client_id));
    assert_eq!(summary["redirect_host"], json!("localhost:7777"));
    assert_eq!(summary["redirect_is_local"], json!(true));
    assert_eq!(summary["requested_abilities"], json!(["read", "build"]));
    assert_eq!(summary["status"], json!("pending"));
    assert_eq!(summary["client_uri"], json!("https://chat.example.com/"));

    let (status, decision) = d
        .approve(
            &request,
            json!({"abilities": ["build"], "project_ids": ["p1"]}),
        )
        .await;
    assert_eq!(status, 200, "{decision}");
    assert_eq!(decision["status"], json!("approved"));
    let redirect_to = decision["redirect_to"].as_str().unwrap();
    assert!(
        redirect_to.starts_with(&format!("{REDIRECT}?code=")),
        "{redirect_to}"
    );
    assert_eq!(param(redirect_to, "state").as_deref(), Some("xyz"));
    assert_eq!(param(redirect_to, "iss"), Some(d.base.clone()));
    let code = param(redirect_to, "code").unwrap();

    let resource = d.resource();
    let (status, issued, headers) = d
        .exchange(&[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", REDIRECT),
            ("client_id", &d.client_id),
            ("code_verifier", VERIFIER),
            ("resource", &resource),
        ])
        .await;
    assert_eq!(status, 200, "{issued}");
    assert_eq!(headers["cache-control"], "no-store");
    let token = issued["access_token"].as_str().unwrap();
    assert!(token.starts_with("oore_"));
    assert_eq!(issued["token_type"], json!("Bearer"));
    assert_eq!(issued["scope"], json!("read build"));
    let expires_in = issued["expires_in"].as_i64().unwrap();
    assert!((expires_in - crate::token::DEFAULT_API_TOKEN_TTL_SECS).abs() < 60);
    assert!(issued.get("refresh_token").is_none());

    // It works on /mcp, and its tools reach only the chosen app.
    let response = d.mcp_tools(Some(token)).await;
    assert_eq!(response.status().as_u16(), 200);
    let apps = d.mcp_call(token, "list_apps", json!({})).await;
    assert_ne!(apps["isError"], json!(true), "{apps}");
    let listed_apps = apps.to_string();
    assert!(listed_apps.contains("Kite"), "{listed_apps}");
    assert!(!listed_apps.contains("Coin"), "{listed_apps}");

    // The API itself refuses it: it is for this MCP server only.
    for path in ["/v1/projects/p1", "/v1/projects", "/v1/api-tokens"] {
        let (status, body) = d.call("GET", Some(token), path, None).await;
        assert_eq!(status, 403, "{path}: {body}");
        assert_eq!(body["code"], json!("token_mcp_only"), "{path}");
    }
    let (status, body) = d
        .call(
            "POST",
            Some(token),
            "/v1/projects/p1/builds",
            Some(json!({})),
        )
        .await;
    assert_eq!(status, 403, "{body}");
    assert_eq!(body["code"], json!("token_mcp_only"));
    let audience: Option<String> =
        sqlx::query_scalar("SELECT audience FROM api_tokens WHERE name = 'Test Chat (MCP)'")
            .fetch_one(&d.pool)
            .await
            .unwrap();
    assert_eq!(audience.as_deref(), Some("mcp"));

    // It shows in the token list under the client's name, with an explicit
    // ability list, and is the approver's.
    let (_, list) = d.call("GET", Some(&d.admin), "/v1/api-tokens", None).await;
    let listed = list["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == json!("Test Chat (MCP)"))
        .expect("token is listed");
    assert_eq!(listed["abilities"], json!(["read", "build"]));
    assert_eq!(listed["project_ids"], json!(["p1"]));
    let stored: Option<String> =
        sqlx::query_scalar("SELECT abilities FROM api_tokens WHERE name = 'Test Chat (MCP)'")
            .fetch_one(&d.pool)
            .await
            .unwrap();
    assert_eq!(stored.as_deref(), Some("[\"read\",\"build\"]"));

    // Revoked in Settings, it stops working.
    let response = d
        .client
        .delete(format!(
            "{}/v1/api-tokens/{}",
            d.base,
            listed["id"].as_str().unwrap()
        ))
        .bearer_auth(&d.admin)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 200);
    assert_eq!(d.mcp_tools(Some(token)).await.status().as_u16(), 401);

    let actions = audit_actions(&d.pool).await;
    assert!(actions.contains(&"mcp_oauth_approved".to_string()));
    assert!(actions.contains(&"api_token_created".to_string()));

    // The request page now says it is done.
    let (_, summary) = d
        .call(
            "GET",
            Some(&d.admin),
            &format!("/v1/mcp/oauth/requests/{request}"),
            None,
        )
        .await;
    assert_eq!(summary["status"], json!("consumed"));
    // No plaintext code or token in the table.
    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM mcp_oauth_requests WHERE instr(code_hash || request_hash || COALESCE(api_token_id, ''), ?1) > 0 \
         OR instr(code_hash || request_hash, ?2) > 0",
    )
    .bind(token)
    .bind(&code)
    .fetch_one(&d.pool)
    .await
    .unwrap();
    assert_eq!(leaked, 0);
}

#[tokio::test]
async fn unknown_clients_and_redirects_get_an_error_page_never_a_redirect() {
    let d = daemon().await;
    for overrides in [
        vec![("redirect_uri", Some("https://evil.example/callback"))],
        vec![("redirect_uri", None)],
        vec![("client_id", Some("https://127.0.0.1/client.json"))],
        vec![("client_id", Some("http://chat.example.com/client.json"))],
        vec![("client_id", None)],
    ] {
        let response = d.authorize(&overrides).await;
        assert_eq!(response.status().as_u16(), 400, "{overrides:?}");
        assert!(response.headers().get("location").is_none());
        let page = response.text().await.unwrap();
        assert!(page.contains("Cannot connect this app"), "{page}");
    }

    // A document naming another client is refused the same way.
    let other = client_server(json!({
        "client_id": "https://chat.example.com/client.json",
        "client_name": "Liar",
        "redirect_uris": [REDIRECT],
    }))
    .await;
    let response = d.authorize(&[("client_id", Some(&other))]).await;
    assert_eq!(response.status().as_u16(), 400);
    assert!(response.headers().get("location").is_none());

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mcp_oauth_requests")
        .fetch_one(&d.pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn bad_requests_from_a_known_client_go_back_with_an_error() {
    let d = daemon().await;
    for (overrides, error) in [
        (
            vec![("response_type", Some("token"))],
            "unsupported_response_type",
        ),
        (vec![("code_challenge", None)], "invalid_request"),
        (
            vec![("code_challenge_method", Some("plain"))],
            "invalid_request",
        ),
        (vec![("resource", None)], "invalid_target"),
        (
            vec![("resource", Some("https://elsewhere.example/mcp"))],
            "invalid_target",
        ),
    ] {
        let response = d.authorize(&overrides).await;
        assert_eq!(response.status().as_u16(), 302, "{overrides:?}");
        let location = location(&response);
        assert!(location.starts_with(REDIRECT), "{location}");
        assert_eq!(param(&location, "error").as_deref(), Some(error));
        assert_eq!(param(&location, "state").as_deref(), Some("xyz"));
        assert_eq!(param(&location, "iss"), Some(d.base.clone()));
    }
}

#[tokio::test]
async fn deny_sends_access_denied_back() {
    let d = daemon().await;
    let request = d.start().await;
    let (status, decision) = d
        .call(
            "POST",
            Some(&d.admin),
            &format!("/v1/mcp/oauth/requests/{request}/deny"),
            None,
        )
        .await;
    assert_eq!(status, 200, "{decision}");
    let redirect_to = decision["redirect_to"].as_str().unwrap();
    assert_eq!(
        param(redirect_to, "error").as_deref(),
        Some("access_denied")
    );
    assert_eq!(param(redirect_to, "state").as_deref(), Some("xyz"));
    assert!(param(redirect_to, "code").is_none());
    // Decided once.
    let (status, body) = d.approve(&request, json!({})).await;
    assert_eq!(
        (status, body["code"].clone()),
        (409, json!("mcp_oauth_not_pending"))
    );
    assert!(
        audit_actions(&d.pool)
            .await
            .contains(&"mcp_oauth_denied".to_string())
    );
}

#[tokio::test]
async fn a_wrong_verifier_is_refused_and_spends_the_code() {
    let d = daemon().await;
    let code = d.code().await;
    let (status, body) = d
        .redeem(&code, "wrong-verifier-wrong-verifier-wrong-verifier-1")
        .await;
    assert_eq!(
        (status, body["error"].clone()),
        (400, json!("invalid_grant"))
    );
    // The right verifier no longer helps: codes work once.
    let (status, body) = d.redeem(&code, VERIFIER).await;
    assert_eq!(
        (status, body["error"].clone()),
        (400, json!("invalid_grant"))
    );
    let tokens: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens")
        .fetch_one(&d.pool)
        .await
        .unwrap();
    assert_eq!(tokens, 0);

    // Another client or redirect URI is refused too.
    let code = d.code().await;
    let resource = d.resource();
    let (status, body, _) = d
        .exchange(&[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", "http://localhost:7777/other"),
            ("client_id", &d.client_id),
            ("code_verifier", VERIFIER),
            ("resource", &resource),
        ])
        .await;
    assert_eq!(
        (status, body["error"].clone()),
        (400, json!("invalid_grant"))
    );
    let (status, body, _) = d
        .exchange(&[("grant_type", "refresh_token"), ("refresh_token", "x")])
        .await;
    assert_eq!(
        (status, body["error"].clone()),
        (400, json!("unsupported_grant_type"))
    );
}

#[tokio::test]
async fn a_reused_code_is_refused_and_revokes_the_first_token() {
    let d = daemon().await;
    let code = d.code().await;
    let (status, issued) = d.redeem(&code, VERIFIER).await;
    assert_eq!(status, 200, "{issued}");
    let token = issued["access_token"].as_str().unwrap();
    assert_eq!(d.mcp_tools(Some(token)).await.status().as_u16(), 200);

    let (status, body) = d.redeem(&code, VERIFIER).await;
    assert_eq!(
        (status, body["error"].clone()),
        (400, json!("invalid_grant"))
    );
    assert_eq!(d.mcp_tools(Some(token)).await.status().as_u16(), 401);
    assert!(
        audit_actions(&d.pool)
            .await
            .contains(&"mcp_oauth_code_reused".to_string())
    );
}

#[tokio::test]
async fn expired_codes_and_requests_are_refused() {
    let d = daemon().await;
    let code = d.code().await;
    sqlx::query("UPDATE mcp_oauth_requests SET code_expires_at = ?1")
        .bind(now_unix() - 1)
        .execute(&d.pool)
        .await
        .unwrap();
    let (status, body) = d.redeem(&code, VERIFIER).await;
    assert_eq!(
        (status, body["error"].clone()),
        (400, json!("invalid_grant"))
    );

    let request = d.start().await;
    sqlx::query("UPDATE mcp_oauth_requests SET expires_at = 1 WHERE status = 'pending'")
        .execute(&d.pool)
        .await
        .unwrap();
    let (status, body) = d.approve(&request, json!({})).await;
    assert_eq!(
        (status, body["code"].clone()),
        (409, json!("mcp_oauth_not_pending"))
    );
}

#[tokio::test]
async fn only_a_person_within_their_own_rights_can_approve() {
    let d = daemon().await;
    let request = d.start().await;
    let approve = format!("/v1/mcp/oauth/requests/{request}/approve");

    // An API token, even an admin's with every ability, cannot.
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
                &format!("/v1/mcp/oauth/requests/{request}{action}"),
                (method == "POST").then(|| json!({})),
            )
            .await;
        assert_eq!(
            (status, body["code"].clone()),
            (403, json!("session_required")),
            "{method} {action}"
        );
    }
    // Signed out: no.
    assert_eq!(d.call("POST", None, &approve, Some(json!({}))).await.0, 401);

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
    let (status, _) = d.approve(&request, json!({"expires_at": 1})).await;
    assert_eq!(status, 400);

    // Within their role it works, and the token is theirs.
    let (status, decision) = d
        .call(
            "POST",
            Some(&d.developer),
            &approve,
            Some(json!({"abilities": ["build", "release_operate"], "approval_abilities": ["release_operate"]})),
        )
        .await;
    assert_eq!(status, 200, "{decision}");
    let code = param(decision["redirect_to"].as_str().unwrap(), "code").unwrap();
    let (status, issued) = d.redeem(&code, VERIFIER).await;
    assert_eq!(status, 200, "{issued}");
    assert_eq!(issued["scope"], json!("read build release_operate"));
    let (owner, role): (String, String) =
        sqlx::query_as("SELECT created_by, role FROM api_tokens WHERE name = 'Test Chat (MCP)'")
            .fetch_one(&d.pool)
            .await
            .unwrap();
    assert_eq!((owner.as_str(), role.as_str()), ("dev", "developer"));
    // "Ask a person first" carries over to the token.
    let ask_first: Option<String> = sqlx::query_scalar(
        "SELECT approval_abilities FROM api_tokens WHERE name = 'Test Chat (MCP)'",
    )
    .fetch_one(&d.pool)
    .await
    .unwrap();
    assert_eq!(ask_first.as_deref(), Some("[\"release_operate\"]"));
}

#[tokio::test]
async fn everything_is_404_while_mcp_is_off() {
    let d = daemon().await;
    let request = d.start().await;
    let code = d.code().await;
    enable(&d.pool, false).await;

    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
    ] {
        assert_eq!(d.call("GET", None, path, None).await.0, 404, "{path}");
    }
    assert_eq!(d.authorize(&[]).await.status().as_u16(), 404);
    assert_eq!(d.redeem(&code, VERIFIER).await.0, 404);
    for (method, action) in [("GET", ""), ("POST", "/approve"), ("POST", "/deny")] {
        let (status, _) = d
            .call(
                method,
                Some(&d.admin),
                &format!("/v1/mcp/oauth/requests/{request}{action}"),
                (method == "POST").then(|| json!({})),
            )
            .await;
        assert_eq!(status, 404, "{method} {action}");
    }
    let (_, meta) = d.call("GET", None, "/v1/meta", None).await;
    assert!(
        !meta["features"]
            .as_array()
            .unwrap()
            .contains(&json!("mcp_oauth"))
    );

    // Back on, the code still works: nothing was spent while off.
    enable(&d.pool, true).await;
    assert_eq!(d.redeem(&code, VERIFIER).await.0, 200);
}

#[test]
fn pkce_is_checked_exactly() {
    // Challenge computed independently (Python hashlib + base64url).
    let expected = "XPuqm3cskrtUUOcv83VFx4VBinMknkdtAXdXFs0_tJU";
    assert_eq!(challenge(VERIFIER), expected);
    assert!(super::pkce_matches(VERIFIER, expected));
    assert!(!super::pkce_matches(VERIFIER, &expected[1..]));
    assert!(!super::pkce_matches(&format!("{VERIFIER}x"), expected));
    // Too short to be a verifier, even if it hashed right.
    let short = "abc";
    assert!(!super::pkce_matches(short, &challenge(short)));
}
