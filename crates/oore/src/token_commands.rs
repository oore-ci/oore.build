//! `oore token create|list|revoke`: API tokens for agents and scripts,
//! without the web UI. On a Local Only host, `oore login` then
//! `oore token create` sets up an agent with no browser.

use clap::{Args, Subcommand, ValueEnum};
use oore_contract::{CreateApiTokenResponse, ListApiTokensResponse};
use serde_json::{Value, json};

use crate::admin_api::{self, api_url, call, confirm, decode, format_time, get, print_json};
use crate::build_commands::{Api, ApiConnectionArgs};

/// How long a token lives when `--expires` is not given.
const DEFAULT_EXPIRY: &str = "90d";

#[derive(Debug, Args)]
pub(crate) struct TokenArgs {
    #[command(subcommand)]
    pub(crate) command: TokenSubcommand,
}

#[derive(Debug, Subcommand)]
pub(crate) enum TokenSubcommand {
    /// Create an API token. It is printed once and never again.
    Create(TokenCreateArgs),
    /// List the API tokens you can see.
    List(TokenListArgs),
    /// Revoke an API token. Anything using it stops working at once.
    Revoke(TokenRevokeArgs),
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(crate) enum TokenRole {
    Owner,
    Admin,
    /// Can build, read and share. The least role that can start builds.
    Developer,
    /// Can read builds and install them.
    QaViewer,
}

impl TokenRole {
    fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Developer => "developer",
            Self::QaViewer => "qa_viewer",
        }
    }
}

/// What a token may do, on top of its role. `read` is always included.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub(crate) enum TokenAbility {
    /// Read apps, pipelines, builds, logs and releases.
    Read,
    /// Start, cancel and re-run builds, write release notes, send to testers.
    Build,
    /// Pause and halt store releases.
    ReleaseOperate,
    /// Raise, resume, complete, approve and promote store releases.
    ReleaseManage,
    /// Change pipelines, secrets, signing, members and settings.
    Manage,
}

impl TokenAbility {
    fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Build => "build",
            Self::ReleaseOperate => "release_operate",
            Self::ReleaseManage => "release_manage",
            Self::Manage => "manage",
        }
    }
}

#[derive(Debug, Args)]
pub(crate) struct TokenCreateArgs {
    /// A name that says who or what uses the token, such as "release agent".
    #[arg(long)]
    name: String,

    /// The token's role. It can never do more than you can.
    #[arg(long, value_enum, default_value = "developer")]
    role: TokenRole,

    /// How long the token lives, such as 30d or 12h, or `never`.
    #[arg(long, default_value = DEFAULT_EXPIRY, value_name = "DURATION")]
    expires: String,

    /// Limit the token to this app. Repeat for several. Without it the
    /// token reaches every app you can.
    #[arg(long = "app", value_name = "PROJECT_ID")]
    apps: Vec<String>,

    /// What the token may do. Repeat for several. Without it the token may
    /// read and build. `read` is always included.
    #[arg(long = "ability", value_enum, value_name = "ABILITY")]
    abilities: Vec<TokenAbility>,

    /// Make the token for this service account, by name or ID, so it acts
    /// as the account rather than you. Owners and admins only.
    #[arg(long = "service-account", value_name = "NAME_OR_ID")]
    service_account: Option<String>,
    /// Ask a person first: calls that need this ability wait until a person
    /// approves them in Oore. Repeat for several. Gives the token the
    /// ability too. Not for `read`.
    #[arg(long = "ask-first", value_enum, value_name = "ABILITY")]
    ask_first: Vec<TokenAbility>,

    #[command(flatten)]
    connection: ApiConnectionArgs,

    /// Print the new token and its details as JSON.
    #[arg(long, default_value = "false")]
    json: bool,
}

#[derive(Debug, Args)]
pub(crate) struct TokenListArgs {
    /// Only tokens whose name contains this.
    #[arg(long)]
    search: Option<String>,

    #[command(flatten)]
    connection: ApiConnectionArgs,

    /// Print the daemon's response as JSON.
    #[arg(long, default_value = "false")]
    json: bool,
}

#[derive(Debug, Args)]
pub(crate) struct TokenRevokeArgs {
    /// ID of the token to revoke, from `oore token list`.
    token_id: String,

    /// Revoke without asking. Required when no terminal is attached.
    #[arg(long, short = 'y', default_value = "false")]
    yes: bool,

    #[command(flatten)]
    connection: ApiConnectionArgs,

    /// Print the daemon's response as JSON.
    #[arg(long, default_value = "false")]
    json: bool,
}

/// The token's expiry as Unix seconds, or `None` for `never`.
fn expires_at(value: &str, now: i64) -> anyhow::Result<Option<i64>> {
    let value = value.trim();
    if value.eq_ignore_ascii_case("never") {
        return Ok(None);
    }
    let duration = humantime::parse_duration(value).map_err(|error| {
        admin_api::UsageError(format!(
            "--expires must be a duration such as 90d or 12h, or never: {error}"
        ))
    })?;
    anyhow::ensure!(duration.as_secs() > 0, "--expires must be longer than zero");
    let seconds = i64::try_from(duration.as_secs()).unwrap_or(i64::MAX);
    Ok(Some(now.saturating_add(seconds)))
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

pub(crate) async fn handle(args: TokenArgs) -> anyhow::Result<()> {
    match args.command {
        TokenSubcommand::Create(args) => create(args).await,
        TokenSubcommand::List(args) => list(args).await,
        TokenSubcommand::Revoke(args) => revoke(args).await,
    }
}

fn create_body(args: &TokenCreateArgs, name: &str, now: i64) -> anyhow::Result<Value> {
    let mut body = json!({ "name": name, "role": args.role.as_str() });
    if let Some(at) = expires_at(&args.expires, now)? {
        body["expires_at"] = json!(at);
    }
    let apps = args
        .apps
        .iter()
        .map(|app| app.trim())
        .filter(|app| !app.is_empty())
        .collect::<Vec<_>>();
    if !apps.is_empty() {
        body["project_ids"] = json!(apps);
    }
    if args.ask_first.contains(&TokenAbility::Read) {
        return Err(admin_api::UsageError(
            "--ask-first read is not possible: reading never waits for a person".into(),
        )
        .into());
    }
    if !args.abilities.is_empty() || !args.ask_first.is_empty() {
        // Without --ability the token reads and builds; asking first for an
        // ability also gives it.
        let chosen: Vec<TokenAbility> = if args.abilities.is_empty() {
            vec![TokenAbility::Read, TokenAbility::Build]
        } else {
            args.abilities.clone()
        };
        let mut abilities = Vec::new();
        for ability in chosen.iter().chain(&args.ask_first) {
            if !abilities.contains(&ability.as_str()) {
                abilities.push(ability.as_str());
            }
        }
        body["abilities"] = json!(abilities);
    }
    if !args.ask_first.is_empty() {
        let mut gated = Vec::new();
        for ability in &args.ask_first {
            if !gated.contains(&ability.as_str()) {
                gated.push(ability.as_str());
            }
        }
        body["approval_abilities"] = json!(gated);
    }
    Ok(body)
}

async fn create(args: TokenCreateArgs) -> anyhow::Result<()> {
    let name = args.name.trim();
    anyhow::ensure!(!name.is_empty(), "--name must not be empty");
    let mut body = create_body(&args, name, now())?;
    let api = Api::connect(&args.connection)?;
    if let Some(account) = args
        .service_account
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
    {
        body["service_account_id"] = json!(resolve_service_account(&api, account).await?);
    }
    let created = call(
        &api,
        reqwest::Method::POST,
        api_url(&api, &["api-tokens"])?,
        Some(&body),
        "token create",
    )
    .await?;
    if args.json {
        return print_json(&created);
    }
    let token: CreateApiTokenResponse = decode(&created, "token create")?;
    eprintln!(
        "Created token \"{}\" ({}), role {}, expires {}.",
        token.name,
        token.id,
        token.role,
        token
            .expires_at
            .map(|at| format_time(Some(at)))
            .unwrap_or_else(|| "never".to_string())
    );
    eprintln!("Copy it now. Oore shows it only once. Agents read it from OORE_TOKEN.");
    // Only the token goes to stdout, so `$(oore token create ...)` captures it.
    println!("{}", token.token);
    Ok(())
}

/// The ID of the service account named `wanted` (or with that ID).
async fn resolve_service_account(api: &Api, wanted: &str) -> anyhow::Result<String> {
    let mut url = api_url(api, &["users"])?;
    url.query_pairs_mut()
        .append_pair("kind", "service")
        .append_pair("limit", "100");
    let listed = call(
        api,
        reqwest::Method::GET,
        url,
        None,
        "service account lookup",
    )
    .await?;
    let accounts = listed["users"].as_array().cloned().unwrap_or_default();
    pick_service_account(&accounts, wanted).ok_or_else(|| {
        admin_api::UsageError(format!(
            "no service account named or with ID {wanted}; create one in Settings > Users"
        ))
        .into()
    })
}

fn pick_service_account(accounts: &[Value], wanted: &str) -> Option<String> {
    accounts
        .iter()
        .find(|a| a["id"].as_str() == Some(wanted))
        .or_else(|| {
            accounts.iter().find(|a| {
                a["display_name"]
                    .as_str()
                    .is_some_and(|name| name.eq_ignore_ascii_case(wanted))
            })
        })
        .and_then(|a| a["id"].as_str().map(str::to_string))
}

async fn list(args: TokenListArgs) -> anyhow::Result<()> {
    let api = Api::connect(&args.connection)?;
    let mut url = api_url(&api, &["api-tokens"])?;
    url.query_pairs_mut().append_pair("limit", "200");
    if let Some(search) = args
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        url.query_pairs_mut().append_pair("q", search);
    }
    let response = get(&api, url, "token list").await?;
    if args.json {
        return print_json(&response);
    }
    let list: ListApiTokensResponse = decode(&response, "token list")?;
    let raw = response["tokens"].as_array().cloned().unwrap_or_default();
    if list.tokens.is_empty() {
        println!("No API tokens. Create one with `oore token create --name <name>`.");
        return Ok(());
    }
    let rows = list
        .tokens
        .iter()
        .zip(raw.iter().map(Some).chain(std::iter::repeat(None)))
        .map(|(token, raw)| {
            let state = if token.is_revoked {
                "revoked"
            } else if token.is_expired {
                "expired"
            } else {
                "active"
            };
            vec![
                token.id.clone(),
                token.name.clone(),
                token.role.clone(),
                raw.map(access_label).unwrap_or_else(|| "-".to_string()),
                state.to_string(),
                token
                    .expires_at
                    .map(|at| format_time(Some(at)))
                    .unwrap_or_else(|| "never".to_string()),
                format_time(token.last_used_at),
                token.created_by_email.clone(),
            ]
        })
        .collect::<Vec<_>>();
    admin_api::print_table(
        &[
            "ID",
            "NAME",
            "ROLE",
            "CAN",
            "STATE",
            "EXPIRES",
            "LAST USED",
            "CREATED BY",
        ],
        &rows,
    );
    Ok(())
}

/// "read, build on 2 apps" from a listed token's abilities and apps.
fn access_label(token: &Value) -> String {
    let abilities = token["abilities"]
        .as_array()
        .map(|abilities| {
            abilities
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .filter(|abilities| !abilities.is_empty())
        .unwrap_or_else(|| "role".to_string());
    match token["project_ids"].as_array().map(Vec::len) {
        Some(0) | None => abilities,
        Some(1) => format!("{abilities} on 1 app"),
        Some(apps) => format!("{abilities} on {apps} apps"),
    }
}

async fn revoke(args: TokenRevokeArgs) -> anyhow::Result<()> {
    let id = args.token_id.trim();
    confirm(
        args.yes,
        &format!("Revoke token {id}? Anything using it stops working."),
    )?;
    let api = Api::connect(&args.connection)?;
    let response = call(
        &api,
        reqwest::Method::DELETE,
        api_url(&api, &["api-tokens", id])?,
        None,
        "token revoke",
    )
    .await?;
    if args.json {
        return print_json(&response);
    }
    println!("Revoked token {id}.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apps_and_abilities_are_sent_only_when_given() {
        let args = |apps: Vec<&str>, abilities: Vec<TokenAbility>| TokenCreateArgs {
            name: "agent".into(),
            role: TokenRole::Developer,
            expires: "never".into(),
            apps: apps.into_iter().map(str::to_string).collect(),
            abilities,
            service_account: None,
            ask_first: vec![],
            connection: ApiConnectionArgs::default(),
            json: false,
        };
        let plain = create_body(&args(vec![], vec![]), "agent", 0).unwrap();
        assert_eq!(plain, json!({ "name": "agent", "role": "developer" }));
        let narrow = create_body(
            &args(
                vec!["proj_1", " "],
                vec![
                    TokenAbility::Build,
                    TokenAbility::ReleaseOperate,
                    TokenAbility::Build,
                ],
            ),
            "agent",
            0,
        )
        .unwrap();
        assert_eq!(narrow["project_ids"], json!(["proj_1"]));
        assert_eq!(narrow["abilities"], json!(["build", "release_operate"]));
        let mut gated = args(vec![], vec![]);
        gated.ask_first = vec![TokenAbility::ReleaseManage];
        let gated = create_body(&gated, "agent", 0).unwrap();
        assert_eq!(
            gated["abilities"],
            json!(["read", "build", "release_manage"])
        );
        assert_eq!(gated["approval_abilities"], json!(["release_manage"]));
        let mut reading = args(vec![], vec![]);
        reading.ask_first = vec![TokenAbility::Read];
        assert!(create_body(&reading, "agent", 0).is_err());
        assert_eq!(
            access_label(&json!({ "abilities": ["read", "build"], "project_ids": ["a", "b"] })),
            "read, build on 2 apps"
        );
        assert_eq!(access_label(&json!({})), "role");

        let accounts = [
            json!({"id": "u1", "display_name": "deploy-bot"}),
            json!({"id": "u2", "display_name": "release-agent"}),
        ];
        assert_eq!(
            pick_service_account(&accounts, "Deploy-Bot").as_deref(),
            Some("u1")
        );
        assert_eq!(pick_service_account(&accounts, "u2").as_deref(), Some("u2"));
        assert_eq!(pick_service_account(&accounts, "nobody"), None);
    }

    #[test]
    fn expiry_defaults_to_ninety_days_and_never_means_none() {
        assert_eq!(
            expires_at(DEFAULT_EXPIRY, 1_000).unwrap(),
            Some(1_000 + 90 * 86_400)
        );
        assert_eq!(expires_at("12h", 0).unwrap(), Some(12 * 3_600));
        assert_eq!(expires_at("Never", 0).unwrap(), None);
        assert!(expires_at("soon", 0).is_err());
    }
}
