use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::{env, fs};

use anyhow::{Context, bail};
use oore_contract::{
    BootstrapTokenRecord, OidcConfigRecord, OidcSecretRecord, OwnerRecord, SetupSessionRecord,
    SetupState, SetupStateFile,
};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use tracing::info;
use uuid::Uuid;

use crate::util::{local_subject_for_email, now_unix, resolve_oored_data_dir};

/// Embedded SQLite migrations, compiled once for the entire crate.
pub(crate) static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// SQLite-backed state store for the setup state machine.
pub struct SetupStore {
    pool: SqlitePool,
    path: PathBuf,
}

impl SetupStore {
    /// Create a new store by connecting to the SQLite database at `path`.
    pub async fn connect(path: PathBuf) -> anyhow::Result<Self> {
        let path = if path.is_absolute() {
            path
        } else {
            env::current_dir()
                .context("failed to resolve the current directory")?
                .join(path)
        };

        if let Some(parent) = path.parent() {
            let parent_existed = parent.try_exists().with_context(|| {
                format!("failed to inspect data directory {}", parent.display())
            })?;
            fs::create_dir_all(parent)
                .with_context(|| format!("failed to create directory: {}", parent.display()))?;
            let default_database = resolve_oored_data_dir()?.join("oore.db");
            if !parent_existed || path == default_database {
                secure_data_directory(parent)?;
            } else {
                validate_existing_data_directory(parent)?;
            }
        }
        secure_database_file(&path)?;

        #[cfg(test)]
        if fs::metadata(&path).map(|m| m.len() == 0).unwrap_or(false) {
            fs::write(&path, test_db::template_db_bytes().await)
                .with_context(|| format!("failed to seed test database {}", path.display()))?;
        }

        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
            .busy_timeout(std::time::Duration::from_secs(5));
        #[cfg(test)]
        let options = options.synchronous(sqlx::sqlite::SqliteSynchronous::Off);

        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect_with(options)
            .await
            .with_context(|| format!("failed to connect to SQLite database: {}", path.display()))?;

        // Run embedded migrations
        MIGRATOR
            .run(&pool)
            .await
            .context("failed to run database migrations")?;

        // Do not reopen the database path while this pool is live. On POSIX,
        // closing another descriptor for the same file can release the
        // process-wide advisory locks that SQLite uses for its WAL.

        Ok(Self { pool, path })
    }

    /// Resolve the database path from (in priority order):
    /// 1. Explicit `override_path` argument
    /// 2. `OORE_SETUP_STATE_FILE` env var
    /// 3. Default: `<data_root>/oore.db` where data root is:
    ///    `OORED_DATA_DIR` -> `OORE_DATA_DIR` -> `dirs::data_dir()/oore`
    pub fn resolve_path(override_path: Option<&str>) -> anyhow::Result<PathBuf> {
        if let Some(p) = override_path {
            return Ok(PathBuf::from(p));
        }

        if let Ok(p) = env::var("OORE_SETUP_STATE_FILE") {
            return Ok(PathBuf::from(p));
        }

        Ok(resolve_oored_data_dir()?.join("oore.db"))
    }

    /// Load the setup state from the database.
    pub async fn load(&self) -> anyhow::Result<SetupStateFile> {
        let row = sqlx::query("SELECT * FROM setup_state WHERE id = 1")
            .fetch_optional(&self.pool)
            .await
            .context("failed to query setup_state")?;

        let row = row.context("no setup state row found — call init_if_missing first")?;

        row_to_state_file(&row)
    }

    /// Save the setup state to the database (INSERT OR REPLACE, transactional).
    pub async fn save(&self, state: &SetupStateFile) -> anyhow::Result<()> {
        sqlx::query(
            r#"
            INSERT OR REPLACE INTO setup_state (
                id, schema_version, instance_id, setup_state,
                bootstrap_token_hash, bootstrap_token_expires_at, bootstrap_token_consumed_at,
                session_hash, session_expires_at,
                oidc_issuer_url, oidc_client_id, oidc_has_client_secret,
                oidc_authorization_endpoint, oidc_token_endpoint,
                oidc_userinfo_endpoint, oidc_jwks_uri, oidc_configured_at,
                oidc_encrypted_client_secret, oidc_secret_stored_at,
                owner_email, owner_oidc_subject, owner_created_at,
                created_at, updated_at
            ) VALUES (
                1, ?1, ?2, ?3,
                ?4, ?5, ?6,
                ?7, ?8,
                ?9, ?10, ?11,
                ?12, ?13,
                ?14, ?15, ?16,
                ?17, ?18,
                ?19, ?20, ?21,
                ?22, ?23
            )
            "#,
        )
        .bind(state.schema_version as i64)
        .bind(&state.instance_id)
        .bind(state.setup_state.to_string())
        // Bootstrap token
        .bind(state.bootstrap_token.as_ref().map(|t| &t.hash))
        .bind(state.bootstrap_token.as_ref().map(|t| t.expires_at))
        .bind(state.bootstrap_token.as_ref().and_then(|t| t.consumed_at))
        // Session
        .bind(state.setup_session.as_ref().map(|s| &s.hash))
        .bind(state.setup_session.as_ref().map(|s| s.expires_at))
        // OIDC config
        .bind(state.oidc_config.as_ref().map(|c| &c.issuer_url))
        .bind(state.oidc_config.as_ref().map(|c| &c.client_id))
        .bind(
            state
                .oidc_config
                .as_ref()
                .map(|c| c.has_client_secret as i32),
        )
        .bind(
            state
                .oidc_config
                .as_ref()
                .map(|c| &c.authorization_endpoint),
        )
        .bind(state.oidc_config.as_ref().map(|c| &c.token_endpoint))
        .bind(
            state
                .oidc_config
                .as_ref()
                .and_then(|c| c.userinfo_endpoint.as_ref()),
        )
        .bind(state.oidc_config.as_ref().map(|c| &c.jwks_uri))
        .bind(state.oidc_config.as_ref().map(|c| c.configured_at))
        // OIDC secret
        .bind(
            state
                .oidc_secret
                .as_ref()
                .map(|s| &s.encrypted_client_secret),
        )
        .bind(state.oidc_secret.as_ref().map(|s| s.stored_at))
        // Owner
        .bind(state.owner.as_ref().map(|o| &o.email))
        .bind(state.owner.as_ref().and_then(|o| o.oidc_subject.as_ref()))
        .bind(state.owner.as_ref().map(|o| o.created_at))
        // Timestamps
        .bind(state.created_at)
        .bind(state.updated_at)
        .execute(&self.pool)
        .await
        .context("failed to save setup state")?;

        Ok(())
    }

    /// Return a reference to the underlying connection pool.
    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// Return the absolute path backing this store.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Ensure the owner user row exists in the `users` table.
    ///
    /// Called on startup after migrations. If `setup_state == Ready` and the
    /// `users` table has zero rows, backfill the owner from the setup state
    /// file. This handles existing instances upgraded from before migration 002.
    pub async fn ensure_owner_user(&self) -> anyhow::Result<()> {
        let sf = self.load().await?;
        if sf.setup_state != SetupState::Ready {
            return Ok(());
        }

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&self.pool)
            .await
            .context("failed to count users")?;

        if count > 0 {
            return Ok(());
        }

        let owner = sf
            .owner
            .as_ref()
            .context("setup is Ready but no owner record exists")?;
        let oidc_subject = owner
            .oidc_subject
            .clone()
            .unwrap_or_else(|| local_subject_for_email(&owner.email));

        let user_id = Uuid::new_v4().to_string();
        let now = now_unix();

        sqlx::query(
            "INSERT INTO users (id, email, oidc_subject, display_name, role, status, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, 'owner', 'active', ?5, ?5)",
        )
        .bind(&user_id)
        .bind(&owner.email)
        .bind(&oidc_subject)
        .bind(&owner.email)
        .bind(now)
        .execute(&self.pool)
        .await
        .context("failed to backfill owner user")?;

        // Audit log
        write_audit_log(
            &self.pool,
            Some(&user_id),
            "owner_backfilled",
            "user",
            Some(&user_id),
            None,
        )
        .await?;

        info!(email = %owner.email, "backfilled owner user from setup state");
        Ok(())
    }

    /// If no setup state row exists, create one with initial
    /// `BootstrapPending` state, a fresh UUID instance id, and the current
    /// timestamp. If it already exists, just load and return it.
    pub async fn init_if_missing(&self) -> anyhow::Result<SetupStateFile> {
        let existing = sqlx::query("SELECT id FROM setup_state WHERE id = 1")
            .fetch_optional(&self.pool)
            .await
            .context("failed to check for existing setup state")?;

        if existing.is_some() {
            return self.load().await;
        }

        let now = now_unix();
        let state = SetupStateFile {
            schema_version: SetupStateFile::CURRENT_SCHEMA_VERSION,
            instance_id: Uuid::new_v4().to_string(),
            setup_state: SetupState::BootstrapPending,
            bootstrap_token: None,
            setup_session: None,
            oidc_config: None,
            oidc_secret: None,
            owner: None,
            created_at: now,
            updated_at: now,
        };

        self.save(&state).await?;

        // Verify the round-trip so we fail loudly on serialization bugs.
        let loaded = self
            .load()
            .await
            .context("failed to reload newly created state")?;
        if loaded.instance_id != state.instance_id {
            bail!("state round-trip verification failed");
        }

        Ok(state)
    }
}

fn current_effective_uid() -> u32 {
    // SAFETY: `geteuid` has no pointer arguments or failure state.
    unsafe { libc::geteuid() }
}

fn secure_data_directory(path: &Path) -> anyhow::Result<()> {
    validate_data_directory_owner(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
        .with_context(|| format!("failed to secure data directory {}", path.display()))
}

fn validate_existing_data_directory(path: &Path) -> anyhow::Result<()> {
    let metadata = validate_data_directory_owner(path)?;
    anyhow::ensure!(
        metadata.permissions().mode() & 0o022 == 0,
        "existing custom database directory is writable by another account: {}",
        path.display()
    );
    Ok(())
}

fn validate_data_directory_owner(path: &Path) -> anyhow::Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)
        .with_context(|| format!("failed to inspect data directory {}", path.display()))?;
    anyhow::ensure!(
        metadata.file_type().is_dir()
            && !metadata.file_type().is_symlink()
            && metadata.uid() == current_effective_uid(),
        "data directory has an unexpected owner or type: {}",
        path.display()
    );
    Ok(metadata)
}

fn secure_database_file(path: &Path) -> anyhow::Result<()> {
    let file = match fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => fs::OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)
            .with_context(|| format!("failed to open database {}", path.display()))?,
        Err(error) => {
            return Err(error)
                .with_context(|| format!("failed to create database {}", path.display()));
        }
    };
    let metadata = file
        .metadata()
        .with_context(|| format!("failed to inspect database {}", path.display()))?;
    anyhow::ensure!(
        metadata.file_type().is_file() && metadata.uid() == current_effective_uid(),
        "database has an unexpected owner or type: {}",
        path.display()
    );
    file.set_permissions(fs::Permissions::from_mode(0o600))
        .with_context(|| format!("failed to secure database {}", path.display()))
}

/// Write an entry to the audit_logs table.
pub async fn write_audit_log(
    pool: &SqlitePool,
    actor_id: Option<&str>,
    action: &str,
    resource_type: &str,
    resource_id: Option<&str>,
    details: Option<&str>,
) -> anyhow::Result<()> {
    let now = now_unix();
    // The API token the request signed in with, when it used one.
    let grant = crate::session::current_grant();
    sqlx::query(
        "INSERT INTO audit_logs (actor_id, action, resource_type, resource_id, details, created_at, token_id, token_name) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )
    .bind(actor_id)
    .bind(action)
    .bind(resource_type)
    .bind(resource_id)
    .bind(details)
    .bind(now)
    .bind(grant.as_ref().map(|g| g.id.clone()))
    .bind(grant.as_ref().map(|g| g.name.clone()))
    .execute(pool)
    .await
    .context("failed to write audit log")?;
    Ok(())
}

/// Fire-and-forget wrapper around [`write_audit_log`] that logs a warning on failure.
pub async fn audit_event(
    pool: &SqlitePool,
    actor_id: Option<&str>,
    action: &str,
    resource_type: &str,
    resource_id: Option<&str>,
    details: Option<&str>,
) {
    if let Err(e) =
        write_audit_log(pool, actor_id, action, resource_type, resource_id, details).await
    {
        tracing::warn!(error = %e, action, resource_type, "failed to write audit log");
    }
}

fn row_to_state_file(row: &sqlx::sqlite::SqliteRow) -> anyhow::Result<SetupStateFile> {
    let schema_version: i64 = row.try_get("schema_version")?;
    let instance_id: String = row.try_get("instance_id")?;
    let state_str: String = row.try_get("setup_state")?;
    let setup_state = state_str
        .parse::<SetupState>()
        .map_err(anyhow::Error::msg)?;

    // Bootstrap token
    let bootstrap_token = {
        let hash: Option<String> = row.try_get("bootstrap_token_hash")?;
        hash.map(|hash| {
            let expires_at: i64 = row.try_get("bootstrap_token_expires_at").unwrap_or(0);
            let consumed_at: Option<i64> =
                row.try_get("bootstrap_token_consumed_at").unwrap_or(None);
            BootstrapTokenRecord {
                hash,
                expires_at,
                consumed_at,
            }
        })
    };

    // Setup session
    let setup_session = {
        let hash: Option<String> = row.try_get("session_hash")?;
        hash.map(|hash| {
            let expires_at: i64 = row.try_get("session_expires_at").unwrap_or(0);
            SetupSessionRecord { hash, expires_at }
        })
    };

    // OIDC config
    let oidc_config = {
        let issuer_url: Option<String> = row.try_get("oidc_issuer_url")?;
        issuer_url.map(|issuer_url| {
            let client_id: String = row.try_get("oidc_client_id").unwrap_or_default();
            let has_client_secret: i32 = row.try_get("oidc_has_client_secret").unwrap_or(0);
            let authorization_endpoint: String = row
                .try_get("oidc_authorization_endpoint")
                .unwrap_or_default();
            let token_endpoint: String = row.try_get("oidc_token_endpoint").unwrap_or_default();
            let userinfo_endpoint: Option<String> =
                row.try_get("oidc_userinfo_endpoint").unwrap_or(None);
            let jwks_uri: String = row.try_get("oidc_jwks_uri").unwrap_or_default();
            let configured_at: i64 = row.try_get("oidc_configured_at").unwrap_or(0);
            OidcConfigRecord {
                issuer_url,
                client_id,
                has_client_secret: has_client_secret != 0,
                authorization_endpoint,
                token_endpoint,
                userinfo_endpoint,
                jwks_uri,
                configured_at,
            }
        })
    };

    // OIDC secret
    let oidc_secret = {
        let encrypted: Option<String> = row.try_get("oidc_encrypted_client_secret")?;
        encrypted.map(|encrypted_client_secret| {
            let stored_at: i64 = row.try_get("oidc_secret_stored_at").unwrap_or(0);
            OidcSecretRecord {
                encrypted_client_secret,
                stored_at,
            }
        })
    };

    // Owner
    let owner = {
        let email: Option<String> = row.try_get("owner_email")?;
        email.map(|email| {
            let oidc_subject: Option<String> = row.try_get("owner_oidc_subject").unwrap_or(None);
            let created_at: i64 = row.try_get("owner_created_at").unwrap_or(0);
            OwnerRecord {
                email,
                oidc_subject,
                created_at,
            }
        })
    };

    let created_at: i64 = row.try_get("created_at")?;
    let updated_at: i64 = row.try_get("updated_at")?;

    Ok(SetupStateFile {
        schema_version: u32::try_from(schema_version).context("schema_version out of u32 range")?,
        instance_id,
        setup_state,
        bootstrap_token,
        setup_session,
        oidc_config,
        oidc_secret,
        owner,
        created_at,
        updated_at,
    })
}

#[cfg(test)]
pub(crate) mod test_db {
    use std::fmt::Write as _;

    use sqlx::sqlite::{
        SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous,
    };
    use sqlx::{Row, SqlitePool};
    use tokio::sync::OnceCell;

    use super::MIGRATOR;

    static SCHEMA_SQL: OnceCell<String> = OnceCell::const_new();
    static TEMPLATE_DB_BYTES: OnceCell<Vec<u8>> = OnceCell::const_new();

    async fn build_schema_sql() -> String {
        let seed = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect seed in-memory sqlite");
        MIGRATOR
            .run(&seed)
            .await
            .expect("run migrations on seed sqlite");

        let ddl_rows: Vec<(String,)> = sqlx::query_as(
            "SELECT sql FROM sqlite_master \
             WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' \
             ORDER BY CASE type \
                 WHEN 'table' THEN 0 \
                 WHEN 'view' THEN 1 \
                 WHEN 'index' THEN 2 \
                 WHEN 'trigger' THEN 3 \
                 ELSE 4 \
             END, rowid",
        )
        .fetch_all(&seed)
        .await
        .expect("read sqlite_master");

        let migration_rows = sqlx::query(
            "SELECT version, description, CAST(installed_on AS TEXT) AS installed_on, \
                    success, checksum, execution_time \
             FROM _sqlx_migrations ORDER BY version",
        )
        .fetch_all(&seed)
        .await
        .expect("read _sqlx_migrations");

        let mut script = String::from("BEGIN;\n");
        for (sql,) in ddl_rows {
            script.push_str(&sql);
            script.push_str(";\n");
        }
        for row in migration_rows {
            let version: i64 = row.get("version");
            let description: String = row.get("description");
            let installed_on: String = row.get("installed_on");
            let success: bool = row.get("success");
            let checksum: Vec<u8> = row.get("checksum");
            let execution_time: i64 = row.get("execution_time");
            let desc_escaped = description.replace('\'', "''");
            let installed_escaped = installed_on.replace('\'', "''");
            let checksum_hex = hex::encode(&checksum);
            let _ = writeln!(
                script,
                "INSERT INTO _sqlx_migrations \
                 (version, description, installed_on, success, checksum, execution_time) \
                 VALUES ({version}, '{desc_escaped}', '{installed_escaped}', {}, X'{checksum_hex}', {execution_time});",
                i32::from(success),
            );
        }
        script.push_str("COMMIT;\n");
        seed.close().await;
        script
    }

    /// Returns a fresh, isolated in-memory SQLite pool with all migrations applied.
    ///
    /// Runs the full migration suite once per test binary to derive the exact
    /// net schema, then replays it inside one transaction per test.
    pub(crate) async fn pool() -> SqlitePool {
        let schema = SCHEMA_SQL.get_or_init(build_schema_sql).await;
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("connect test in-memory sqlite");
        sqlx::raw_sql(schema.as_str())
            .execute(&pool)
            .await
            .expect("apply cached test schema");
        pool
    }

    /// Returns an isolated in-memory SQLite pool with migrations applied and `statements` executed.
    pub(crate) async fn pool_with_sql(statements: &[&'static str]) -> SqlitePool {
        let pool = pool().await;
        for &statement in statements {
            sqlx::raw_sql(statement)
                .execute(&pool)
                .await
                .expect("seed test sqlite fixture");
        }
        pool
    }

    /// Returns the bytes of a pre-migrated SQLite database file, built once per
    /// test binary for fast `SetupStore::connect` initialization in tests.
    pub(crate) async fn template_db_bytes() -> &'static [u8] {
        TEMPLATE_DB_BYTES
            .get_or_init(|| async {
                let schema = SCHEMA_SQL.get_or_init(build_schema_sql).await;
                let dir = tempfile::tempdir().expect("create template db tempdir");
                let path = dir.path().join("template.db");
                let options = SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true)
                    .journal_mode(SqliteJournalMode::Delete)
                    .synchronous(SqliteSynchronous::Off);
                let pool = SqlitePoolOptions::new()
                    .max_connections(1)
                    .connect_with(options)
                    .await
                    .expect("connect template sqlite");
                sqlx::raw_sql(schema.as_str())
                    .execute(&pool)
                    .await
                    .expect("apply cached schema to template sqlite");
                MIGRATOR
                    .run(&pool)
                    .await
                    .expect("verify template sqlite migrations");
                pool.close().await;
                std::fs::read(&path).expect("read template sqlite bytes")
            })
            .await
            .as_slice()
    }

    /// Starts a live test router backed by `store` on an ephemeral loopback port
    /// and returns its base URL (`http://127.0.0.1:<port>`).
    pub(crate) async fn spawn_router(store: super::SetupStore, key: Vec<u8>) -> String {
        let metrics = crate::observability::metrics_builder()
            .build_recorder()
            .handle();
        let router = crate::build_router(store, key, metrics).await.unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap();
        });
        base
    }

    /// Reusable live-router test harness backed by a temporary SQLite store.
    pub(crate) struct TestDaemon {
        pub(crate) base: String,
        pub(crate) pool: SqlitePool,
        pub(crate) client: reqwest::Client,
        pub(crate) _dir: tempfile::TempDir,
    }

    impl TestDaemon {
        /// Starts a daemon with `seed_sql` executed before the router starts.
        pub(crate) async fn start(seed_sql: &[&'static str]) -> Self {
            Self::start_with_setup(seed_sql, None).await
        }

        /// Starts a daemon after initializing setup state (optionally overriding it) and running `seed_sql`.
        pub(crate) async fn start_with_setup(
            seed_sql: &[&'static str],
            setup_state: Option<Option<oore_contract::SetupState>>,
        ) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let store = super::SetupStore::connect(dir.path().join("data/oore.db"))
                .await
                .unwrap();
            if let Some(override_state) = setup_state {
                let mut setup = store.init_if_missing().await.unwrap();
                if let Some(state) = override_state {
                    setup.setup_state = state;
                    store.save(&setup).await.unwrap();
                }
            }
            let pool = store.pool().clone();
            for &statement in seed_sql {
                sqlx::query(statement).execute(&pool).await.unwrap();
            }
            let base = spawn_router(store, vec![7u8; 32]).await;
            Self {
                base,
                pool,
                client: reqwest::Client::new(),
                _dir: dir,
            }
        }

        pub(crate) async fn session(&self, user_id: &str) -> String {
            crate::session::SessionStore::new(self.pool.clone())
                .create_session(user_id, 3600)
                .await
                .unwrap()
        }

        pub(crate) async fn request(
            &self,
            method: &str,
            token: Option<&str>,
            path: &str,
            body: Option<serde_json::Value>,
        ) -> (u16, serde_json::Value) {
            let url = format!("{}{path}", self.base);
            let mut req = match method {
                "GET" => self.client.get(url),
                "POST" => self.client.post(url),
                "PUT" => self.client.put(url),
                "PATCH" => self.client.patch(url),
                "DELETE" => self.client.delete(url),
                other => panic!("unsupported method {other}"),
            };
            if let Some(token) = token {
                req = req.bearer_auth(token);
            }
            if let Some(body) = body {
                req = req.json(&body);
            }
            let response = req.send().await.unwrap();
            let status = response.status().as_u16();
            (
                status,
                response.json().await.unwrap_or(serde_json::Value::Null),
            )
        }

        pub(crate) async fn get(&self, token: &str, path: &str) -> (u16, serde_json::Value) {
            self.request("GET", Some(token), path, None).await
        }
    }

    #[tokio::test]
    async fn cached_test_pool_matches_fresh_migration_schema() {
        let fresh = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        MIGRATOR.run(&fresh).await.unwrap();

        let cached = pool().await;
        let query = "SELECT type, name, tbl_name, sql FROM sqlite_master \
                     WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name";
        let fresh_schema: Vec<(String, String, String, Option<String>)> =
            sqlx::query_as(query).fetch_all(&fresh).await.unwrap();
        let cached_schema: Vec<(String, String, String, Option<String>)> =
            sqlx::query_as(query).fetch_all(&cached).await.unwrap();
        assert_eq!(fresh_schema, cached_schema);

        // Running MIGRATOR against the cached pool must be a clean no-op.
        MIGRATOR.run(&cached).await.unwrap();
    }
}
