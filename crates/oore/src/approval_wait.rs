//! "Ask a person first": when a token's call needs a person's approval, the
//! daemon answers 202 with an approval request instead of running it. The
//! command says "Waiting for approval: <url>" and exits 2, or with `--wait`
//! polls the request until a person decides and then carries on with the
//! call's answer.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::Value;

use crate::build_commands::Api;
use crate::cli_contract::{CliError, exit};

static WAIT: AtomicBool = AtomicBool::new(false);

/// Seconds between checks while waiting.
const POLL_SECS: u64 = 5;

/// Wait for a person's answer instead of exiting 2.
pub(crate) fn wait_for_approval(on: bool) {
    if on {
        WAIT.store(true, Ordering::Relaxed);
    }
}

/// The approval request in a 202 answer, if this is one.
pub(crate) fn pending_approval(status: u16, text: &str) -> Option<Value> {
    if status != 202 {
        return None;
    }
    let body: Value = serde_json::from_str(text).ok()?;
    (body.get("token_id").is_some() && body.get("ability").is_some()).then_some(body)
}

fn place(approval: &Value) -> String {
    approval
        .get("url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "approval request {} (Approvals in Oore)",
                approval.get("id").and_then(Value::as_str).unwrap_or("")
            )
        })
}

/// Settle a held call: exit 2 now, or wait for a person and answer with
/// the call's own status and body once it ran.
pub(crate) async fn settle(api: &Api, approval: Value) -> anyhow::Result<(u16, String)> {
    let place = place(&approval);
    let id = approval
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let json = crate::cli_contract::json_requested(std::env::args_os());
    if !WAIT.load(Ordering::Relaxed) {
        if json {
            crate::cli_contract::print_json(&approval)?;
        } else {
            println!("Waiting for approval: {place}");
        }
        return Err(CliError::outcome(
            exit::BLOCKED,
            "waiting_for_approval",
            format!("waiting for approval: {place}"),
        )
        .with_hint("A person approves it in Oore. Run again with --wait to wait for the answer.")
        .into());
    }

    eprintln!("Waiting for approval: {place}");
    let url = api.url_with(&["v1", "approval-requests", &id])?;
    loop {
        tokio::time::sleep(Duration::from_secs(POLL_SECS)).await;
        let response = api.execute(api.client.get(url.clone())).await?;
        let status = response.status().as_u16();
        let text = response.text().await.unwrap_or_default();
        if !(200..300).contains(&status) {
            return Err(CliError::from_api(status, "approval request", &text).into());
        }
        let request: Value = serde_json::from_str(&text).unwrap_or_default();
        match request.get("status").and_then(Value::as_str) {
            Some("pending" | "running") => continue,
            Some("approved") => {
                let result = &request["result"];
                let status = result["status"].as_u64().unwrap_or(200) as u16;
                let body = result
                    .get("body")
                    .filter(|body| !body.is_null())
                    .map(Value::to_string)
                    .unwrap_or_default();
                return Ok((status, body));
            }
            Some("denied") => {
                return Err(CliError::new(
                    exit::NOT_ALLOWED,
                    "approval_denied",
                    format!("a person denied the call ({place})"),
                )
                .into());
            }
            Some("failed") => {
                let body = request["result"]["body"].to_string();
                let status = request["result"]["status"].as_u64().unwrap_or(500) as u16;
                return Err(CliError::from_api(status, "approved call", &body).into());
            }
            _ => {
                return Err(CliError::new(
                    exit::BLOCKED,
                    "approval_expired",
                    format!("nobody approved the call in time ({place})"),
                )
                .into());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_approval_answer_counts() {
        let body = r#"{"id":"a1","status":"pending","ability":"build","token_id":"t1","url":"https://oore.example/approvals/a1"}"#;
        let approval = pending_approval(202, body).unwrap();
        assert_eq!(place(&approval), "https://oore.example/approvals/a1");
        assert!(pending_approval(200, body).is_none());
        assert!(pending_approval(202, r#"{"id":"b1"}"#).is_none());
        let no_url =
            pending_approval(202, r#"{"id":"a2","ability":"build","token_id":"t1"}"#).unwrap();
        assert!(place(&no_url).starts_with("approval request a2"));
    }
}
