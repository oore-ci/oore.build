use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Component, Path as FsPath, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, LazyLock, Mutex as StdMutex, PoisonError};

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use base64::Engine as _;
use chrono::{DateTime, NaiveDateTime, Utc};
use oore_contract::{
    IosExportMethod, IosProvisioningProfileInput, IosProvisioningProfileSummary, IosSigningMode,
    ListPipelineIosDevicesResponse, PipelineIosSigningResponse, RegisterIosDeviceRequest,
    RegisterIosDeviceResponse, RegisteredIosDevice, RunnerIosProvisioningProfile,
    RunnerIosSigningBundle, RunnerIosSigningResponse, SyncPipelineIosSigningResponse,
    UpdatePipelineIosSigningRequest,
};
use rand::RngCore;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, SqlitePool};
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::AppState;
use crate::app_store_connect_keys;
use crate::apple_api::{self, AppleApiCredentials};
use crate::crypto::{self, decrypt_opt, encrypt_opt};
use crate::extractors::AuthUser;
use crate::project_rbac::{ProjectPermission, require_pipeline_project_permission};
use crate::runners::{RunnerAuth, require_active_job_signing_grant};
use crate::util::{
    ApiFailure, ApiResult, bad_gateway, bad_request, forbidden, internal_err,
    is_foreign_key_violation, log_internal_err, map_store_error, not_found, now_unix, trim_opt,
};

pub const MAX_IOS_SIGNING_REQUEST_BYTES: usize = 10 * 1024 * 1024;
const MAX_P12_BYTES: usize = 2 * 1024 * 1024;
const MAX_PROFILE_BYTES: usize = 2 * 1024 * 1024;
const MAX_API_P8_BYTES: usize = 16 * 1024;
const MAX_PROFILE_COUNT: usize = 32;
const MAX_BUNDLE_IDS: usize = 32;
const MAX_TEAM_ID_LEN: usize = 32;
const MAX_DEVICE_NAME_LEN: usize = 128;
const MAX_UDID_LEN: usize = 64;

#[derive(Debug, Clone, Default, FromRow)]
struct IosSigningSettingsRow {
    id: String,
    enabled: i32,
    mode: String,
    team_id: Option<String>,
    export_method: String,
    bundle_ids_json: String,
    p12_filename: Option<String>,
    p12_encrypted: Option<String>,
    p12_password_encrypted: Option<String>,
    p12_fingerprint: Option<String>,
    p12_expires_at: Option<i64>,
    api_key_id: Option<String>,
    api_issuer_id: Option<String>,
    api_private_key_encrypted: Option<String>,
    shared_api_key_id: Option<String>,
    updated_at: i64,
    identity_id: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
struct IosProvisioningProfileRow {
    bundle_id: String,
    profile_filename: Option<String>,
    profile_encrypted: Option<String>,
    profile_uuid: Option<String>,
    profile_name: Option<String>,
    team_id: Option<String>,
    expires_at: Option<i64>,
    checksum: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
struct IosDeviceRow {
    id: String,
    device_id: Option<String>,
    udid: String,
    name: String,
    platform: String,
    status: String,
    added_at: i64,
    last_synced_at: Option<i64>,
}

#[derive(Debug, Clone)]
struct ParsedProvisioningProfile {
    bundle_id: String,
    profile_uuid: Option<String>,
    profile_name: Option<String>,
    team_id: Option<String>,
    expires_at: Option<i64>,
    distribution: ProfileDistribution,
}

/// Distribution type read from a provisioning profile's plist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProfileDistribution {
    Development,
    AdHoc,
    AppStore,
    Enterprise,
}

impl ProfileDistribution {
    fn from_profile_json(json: &serde_json::Value) -> Self {
        if json
            .get("ProvisionsAllDevices")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
        {
            return Self::Enterprise;
        }
        if json.get("ProvisionedDevices").is_none() {
            return Self::AppStore;
        }
        let get_task_allow = json
            .get("Entitlements")
            .and_then(|e| e.get("get-task-allow"))
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        if get_task_allow {
            Self::Development
        } else {
            Self::AdHoc
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Development => "development",
            Self::AdHoc => "ad hoc",
            Self::AppStore => "App Store",
            Self::Enterprise => "enterprise",
        }
    }

    fn matches(self, export_method: IosExportMethod) -> bool {
        matches!(
            (self, export_method),
            (Self::AdHoc, IosExportMethod::AdHoc) | (Self::AppStore, IosExportMethod::AppStore)
        )
    }
}

fn expected_profile_label(export_method: IosExportMethod) -> &'static str {
    match export_method {
        IosExportMethod::AdHoc => "an ad hoc distribution",
        IosExportMethod::AppStore => "an App Store distribution",
    }
}

#[derive(Debug, Clone, Default)]
struct ParsedP12Metadata {
    fingerprint: Option<String>,
    expires_at: Option<i64>,
    serial_number: Option<String>,
}

#[derive(Debug, Clone)]
struct GeneratedApiCertificateBundle {
    certificate_id: String,
    p12_base64: String,
    p12_password: String,
    metadata: ParsedP12Metadata,
}

type GeneratedIosProfile = (
    String,
    Vec<u8>,
    Option<ParsedProvisioningProfile>,
    apple_api::AppleProfileRecord,
);

struct SigningScratch {
    dir: PathBuf,
    keychain: Option<PathBuf>,
}

impl SigningScratch {
    fn new() -> anyhow::Result<Self> {
        let dir = std::env::temp_dir().join(format!("oore-ios-signing-{}", Uuid::new_v4()));
        #[cfg(unix)]
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        #[cfg(not(unix))]
        fs::create_dir(&dir)?;
        Ok(Self {
            dir,
            keychain: None,
        })
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    fn write(&self, name: &str, data: impl AsRef<[u8]>, label: &str) -> anyhow::Result<PathBuf> {
        let path = self.path(name);
        fs::write(&path, data)
            .map_err(|e| anyhow::anyhow!("failed to write {label} '{}': {e}", path.display()))?;
        Ok(path)
    }

    fn write_secret(
        &self,
        name: &str,
        data: impl AsRef<[u8]>,
        label: &str,
    ) -> anyhow::Result<PathBuf> {
        let path = self.write(name, data, label)?;
        set_strict_permissions(&path);
        Ok(path)
    }
}

impl Drop for SigningScratch {
    fn drop(&mut self) {
        if let Some(path) = self.keychain.take() {
            let path = path.to_string_lossy().into_owned();
            let _ = Command::new("security")
                .args(["delete-keychain", path.as_str()])
                .output();
            let _ = fs::remove_file(path);
        }
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn validate_materialized_filename(value: String, field_name: &str) -> Result<String, ApiFailure> {
    let mut components = FsPath::new(&value).components();
    let is_single_normal_component =
        matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none();
    if !is_single_normal_component || value.contains('/') || value.contains('\\') {
        return Err(bad_request(
            "invalid_filename",
            format!("{field_name} must be a filename, not a path"),
        ));
    }
    Ok(value)
}

fn mode_str(mode: IosSigningMode) -> &'static str {
    match mode {
        IosSigningMode::Manual => "manual",
        IosSigningMode::Api => "api",
        IosSigningMode::Hybrid => "hybrid",
    }
}

fn parse_mode(raw: &str) -> IosSigningMode {
    match raw {
        "api" => IosSigningMode::Api,
        "hybrid" => IosSigningMode::Hybrid,
        _ => IosSigningMode::Manual,
    }
}

fn parse_bundle_ids(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn encode_bundle_ids(bundle_ids: &[String]) -> String {
    serde_json::to_string(bundle_ids).unwrap_or_else(|_| "[]".to_string())
}

fn decode_b64(value: &str) -> anyhow::Result<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(value)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(value))
        .map_err(|e| anyhow::anyhow!("invalid base64 payload: {e}"))
}

fn encode_b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn decode_bounded_b64(
    payload: &str,
    max_bytes: usize,
    code: &str,
    invalid_msg: impl Into<String>,
    size_msg: impl Into<String>,
) -> Result<Vec<u8>, ApiFailure> {
    let bytes = decode_b64(payload).map_err(|_| bad_request(code, invalid_msg))?;
    if bytes.is_empty() || bytes.len() > max_bytes {
        return Err(bad_request(code, size_msg));
    }
    Ok(bytes)
}

fn encrypt_secret(
    value: &str,
    encryption_key: &[u8],
    message: &'static str,
) -> Result<Option<String>, ApiFailure> {
    encrypt_opt(Some(value), encryption_key).map_err(log_internal_err("encryption_error", message))
}

fn decrypt_secret(
    value: Option<&str>,
    encryption_key: &[u8],
    message: &'static str,
) -> Result<Option<String>, ApiFailure> {
    decrypt_opt(value, encryption_key).map_err(log_internal_err("decryption_error", message))
}

fn is_valid_team_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_TEAM_ID_LEN
        && value
            .chars()
            .all(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit())
}

fn is_valid_bundle_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_' | '*'))
}

fn sanitize_bundle_ids(bundle_ids: &[String]) -> anyhow::Result<Vec<String>> {
    if bundle_ids.len() > MAX_BUNDLE_IDS {
        anyhow::bail!("too many bundle identifiers (max {MAX_BUNDLE_IDS})");
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in bundle_ids {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !is_valid_bundle_id(trimmed) {
            anyhow::bail!("invalid bundle identifier '{trimmed}'");
        }
        if seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    Ok(out)
}

fn parse_rfc3339_ts(value: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|dt| dt.with_timezone(&Utc).timestamp())
}

fn parse_bundle_from_application_identifier(value: &str, team_id: Option<&str>) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(team) = team_id
        && let Some(rest) = trimmed.strip_prefix(&format!("{team}."))
    {
        return Some(rest.to_string());
    }
    trimmed.split_once('.').map(|(_, rest)| rest.to_string())
}

async fn parse_provisioning_profile(
    profile_bytes: Vec<u8>,
) -> anyhow::Result<ParsedProvisioningProfile> {
    tokio::task::spawn_blocking(move || {
        let scratch = SigningScratch::new()?;
        let temp_path = scratch.write(
            "profile.mobileprovision",
            &profile_bytes,
            "temporary provisioning profile",
        )?;

        let cms_output = Command::new("security")
            .args(["cms", "-D", "-i"])
            .arg(&temp_path)
            .output()
            .map_err(|e| anyhow::anyhow!("failed to execute security cms: {e}"))?;
        if !cms_output.status.success() {
            let stderr = String::from_utf8_lossy(&cms_output.stderr);
            anyhow::bail!("failed to decode provisioning profile (security cms): {stderr}");
        }

        let mut child = Command::new("plutil")
            .args(["-convert", "json", "-o", "-", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| anyhow::anyhow!("failed to start plutil: {e}"))?;
        if let Some(stdin) = child.stdin.as_mut() {
            stdin
                .write_all(&cms_output.stdout)
                .map_err(|e| anyhow::anyhow!("failed to pipe plist into plutil: {e}"))?;
        }
        let plutil_output = child
            .wait_with_output()
            .map_err(|e| anyhow::anyhow!("failed to wait for plutil: {e}"))?;
        if !plutil_output.status.success() {
            let stderr = String::from_utf8_lossy(&plutil_output.stderr);
            anyhow::bail!("failed to parse provisioning profile plist with plutil: {stderr}");
        }

        let json: serde_json::Value = serde_json::from_slice(&plutil_output.stdout)
            .map_err(|e| anyhow::anyhow!("failed to parse provisioning profile JSON: {e}"))?;

        let str_field = |key: &str| json.get(key).and_then(|v| v.as_str()).map(str::to_string);
        let profile_uuid = str_field("UUID");
        let profile_name = str_field("Name");
        let team_id = json
            .get("TeamIdentifier")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let expires_at = json
            .get("ExpirationDate")
            .and_then(|v| v.as_str())
            .and_then(parse_rfc3339_ts);
        let bundle_id = json
            .get("Entitlements")
            .and_then(|v| v.as_object())
            .and_then(|ent| ent.get("application-identifier"))
            .and_then(|v| v.as_str())
            .and_then(|value| parse_bundle_from_application_identifier(value, team_id.as_deref()))
            .ok_or_else(|| {
                anyhow::anyhow!("failed to derive bundle identifier from provisioning profile")
            })?;

        Ok(ParsedProvisioningProfile {
            bundle_id,
            profile_uuid,
            profile_name,
            team_id,
            expires_at,
            distribution: ProfileDistribution::from_profile_json(&json),
        })
    })
    .await
    .map_err(|e| anyhow::anyhow!("parse_provisioning_profile task panicked: {e}"))?
}

/// A provisioning profile read for the project credential library.
pub(crate) struct InspectedProfile {
    pub bundle_id: String,
    pub profile_uuid: Option<String>,
    pub profile_name: Option<String>,
    pub team_id: Option<String>,
    pub expires_at: Option<i64>,
    /// `None` for development and enterprise profiles, which the library
    /// does not sign with.
    pub export_method: Option<IosExportMethod>,
    pub distribution: &'static str,
}

pub(crate) async fn inspect_provisioning_profile(
    profile_bytes: Vec<u8>,
) -> anyhow::Result<InspectedProfile> {
    let parsed = parse_provisioning_profile(profile_bytes).await?;
    Ok(InspectedProfile {
        export_method: match parsed.distribution {
            ProfileDistribution::AdHoc => Some(IosExportMethod::AdHoc),
            ProfileDistribution::AppStore => Some(IosExportMethod::AppStore),
            ProfileDistribution::Development | ProfileDistribution::Enterprise => None,
        },
        distribution: parsed.distribution.label(),
        bundle_id: parsed.bundle_id,
        profile_uuid: parsed.profile_uuid,
        profile_name: parsed.profile_name,
        team_id: parsed.team_id,
        expires_at: parsed.expires_at,
    })
}

/// The certificate's expiry, checking the password opens it.
pub(crate) async fn inspect_p12(
    p12_bytes: Vec<u8>,
    password: String,
) -> anyhow::Result<Option<i64>> {
    Ok(parse_p12_metadata(p12_bytes, password).await?.expires_at)
}

fn set_strict_permissions(path: &FsPath) {
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
}

fn random_secret_hex() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn normalize_serial(value: &str) -> String {
    let filtered: String = value
        .chars()
        .filter(|ch| ch.is_ascii_hexdigit())
        .map(|ch| ch.to_ascii_uppercase())
        .collect();
    let trimmed = filtered.trim_start_matches('0');
    if trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

fn find_matching_cert_id(
    records: &[apple_api::AppleCertificateRecord],
    serial: &str,
) -> Option<String> {
    records
        .iter()
        .find(|record| {
            record
                .serial_number
                .as_deref()
                .map(normalize_serial)
                .as_deref()
                == Some(serial)
        })
        .map(|record| record.certificate_id.clone())
}

fn parse_openssl_time(value: &str) -> Option<i64> {
    let raw = value.trim();
    if raw.is_empty() {
        return None;
    }
    let utc_value = raw
        .strip_suffix(" GMT")
        .or_else(|| raw.strip_suffix(" UTC"))
        .unwrap_or(raw);
    NaiveDateTime::parse_from_str(utc_value, "%b %e %H:%M:%S %Y")
        .ok()
        .map(|dt| DateTime::<Utc>::from_naive_utc_and_offset(dt, Utc).timestamp())
}

/// Reads PKCS#12 data across both macOS LibreSSL and OpenSSL 3.
///
/// OpenSSL 3 needs `-legacy` for older 3DES/SHA1 bundles, while LibreSSL does
/// not recognize that option. Try the portable command first and only retry
/// with OpenSSL 3's compatibility provider when the bundle requires it.
fn run_openssl_pkcs12(args: &[&str]) -> std::io::Result<Output> {
    let primary = Command::new("openssl").arg("pkcs12").args(args).output()?;
    if primary.status.success() {
        return Ok(primary);
    }

    let legacy = Command::new("openssl")
        .args(["pkcs12", "-legacy"])
        .args(args)
        .output()?;

    let legacy_stderr = String::from_utf8_lossy(&legacy.stderr);
    if legacy.status.success()
        || !(legacy_stderr.contains("unknown option") && legacy_stderr.contains("-legacy"))
    {
        Ok(legacy)
    } else {
        Ok(primary)
    }
}

fn run_openssl_ok(args: &[&str], exec_ctx: &str, fail_ctx: &str) -> anyhow::Result<Vec<u8>> {
    let out = Command::new("openssl")
        .args(args)
        .output()
        .map_err(|e| anyhow::anyhow!("{exec_ctx}: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!("{fail_ctx}: {stderr}");
    }
    Ok(out.stdout)
}

fn extract_p12_parts(
    scratch: &SigningScratch,
    p12_bytes: &[u8],
    p12_password: &str,
    clcerts_only: bool,
) -> anyhow::Result<(PathBuf, PathBuf)> {
    let p12_path = scratch.write_secret("input.p12", p12_bytes, "temporary p12 bundle")?;
    let pass_path = scratch.write_secret("pass.txt", p12_password, "temporary p12 password")?;
    let p12_arg = p12_path.to_string_lossy();
    let passin = format!("file:{}", pass_path.display());

    let mut cert_args = vec!["-in", p12_arg.as_ref()];
    if clcerts_only {
        cert_args.push("-clcerts");
    }
    cert_args.extend(["-nokeys", "-passin", &passin]);
    let cert_out = run_openssl_pkcs12(&cert_args)
        .map_err(|e| anyhow::anyhow!("failed to execute openssl pkcs12: {e}"))?;
    if !cert_out.status.success() {
        let stderr = String::from_utf8_lossy(&cert_out.stderr);
        anyhow::bail!("failed to parse p12 certificate with openssl: {stderr}");
    }
    let cert_path = scratch.write_secret("cert.pem", &cert_out.stdout, "temporary certificate")?;

    let key_out = run_openssl_pkcs12(&[
        "-in",
        p12_arg.as_ref(),
        "-nocerts",
        "-nodes",
        "-passin",
        &passin,
    ])
    .map_err(|e| anyhow::anyhow!("failed to execute openssl pkcs12: {e}"))?;
    if !key_out.status.success() {
        let stderr = String::from_utf8_lossy(&key_out.stderr);
        anyhow::bail!("failed to parse p12 private key with openssl: {stderr}");
    }
    let key_path = scratch.write_secret("key.pem", &key_out.stdout, "temporary private key")?;

    Ok((cert_path, key_path))
}

fn export_legacy_p12_blocking(
    scratch: &SigningScratch,
    key_path: &FsPath,
    cert_path: &FsPath,
) -> anyhow::Result<(Vec<u8>, String)> {
    let password = random_secret_hex();
    let pass_path = scratch.write_secret("export-pass.txt", &password, "temporary p12 password")?;
    let out_path = scratch.path("export.p12");
    let passout = format!("file:{}", pass_path.display());

    // Force legacy PKCS#12 encoding that macOS security import
    // (SecKeychainItemImport) actually supports.
    run_openssl_ok(
        &[
            "pkcs12",
            "-export",
            "-certpbe",
            "PBE-SHA1-3DES",
            "-keypbe",
            "PBE-SHA1-3DES",
            "-macalg",
            "SHA1",
            "-inkey",
            key_path.to_string_lossy().as_ref(),
            "-in",
            cert_path.to_string_lossy().as_ref(),
            "-name",
            "Oore CI iOS Distribution",
            "-out",
            out_path.to_string_lossy().as_ref(),
            "-passout",
            &passout,
        ],
        "failed to execute openssl pkcs12 export",
        "failed to export p12 with legacy encoding",
    )?;
    let bytes =
        fs::read(&out_path).map_err(|e| anyhow::anyhow!("failed to read exported p12: {e}"))?;
    Ok((bytes, password))
}

async fn parse_p12_metadata(
    p12_bytes: Vec<u8>,
    p12_password: String,
) -> anyhow::Result<ParsedP12Metadata> {
    tokio::task::spawn_blocking(move || {
        let scratch = SigningScratch::new()?;
        let (cert_path, key_path) = extract_p12_parts(&scratch, &p12_bytes, &p12_password, true)?;
        let cert_arg = cert_path.to_string_lossy();
        let key_arg = key_path.to_string_lossy();

        let cert_pub = run_openssl_ok(
            &["x509", "-in", &cert_arg, "-pubkey", "-noout"],
            "failed to inspect p12 certificate public key",
            "failed to compare p12 certificate public key",
        )?;
        let key_pub = run_openssl_ok(
            &["pkey", "-in", &key_arg, "-pubout"],
            "failed to inspect p12 private key",
            "failed to compare p12 private key",
        )?;
        if cert_pub != key_pub {
            anyhow::bail!("p12 certificate does not match its private key");
        }

        let meta_stdout = run_openssl_ok(
            &[
                "x509",
                "-in",
                &cert_arg,
                "-noout",
                "-fingerprint",
                "-sha256",
                "-enddate",
                "-serial",
            ],
            "failed to execute openssl x509",
            "failed to inspect p12 certificate metadata",
        )?;

        let stdout = String::from_utf8_lossy(&meta_stdout);
        let mut metadata = ParsedP12Metadata::default();
        for line in stdout.lines().map(str::trim) {
            if let Some((_, value)) = line.split_once("Fingerprint=") {
                metadata.fingerprint = Some(value.replace(':', "").to_uppercase());
            } else if let Some(value) = line.strip_prefix("notAfter=") {
                metadata.expires_at = parse_openssl_time(value);
            } else if let Some(value) = line.strip_prefix("serial=") {
                metadata.serial_number = Some(normalize_serial(value));
            }
        }
        Ok(metadata)
    })
    .await
    .map_err(|e| anyhow::anyhow!("parse_p12_metadata task panicked: {e}"))?
}

/// Imports the p12 into a scratch keychain and checks that it yields a signing
/// identity. The keychain calls run in-process so neither the p12 password nor
/// the keychain password ever appears on a process command line.
async fn verify_p12_keychain_import_compatibility(
    p12_bytes: Vec<u8>,
    p12_password: String,
) -> anyhow::Result<()> {
    tokio::task::spawn_blocking(move || {
        let mut scratch = SigningScratch::new()?;
        let keychain_path = scratch.path(&format!("import-check-{}.keychain-db", Uuid::new_v4()));
        scratch.keychain = Some(keychain_path.clone());
        import_p12_into_scratch_keychain(&keychain_path, &p12_bytes, &p12_password)
    })
    .await
    .map_err(|e| anyhow::anyhow!("verify_p12_keychain_import_compatibility task panicked: {e}"))?
}

#[cfg(target_os = "macos")]
fn import_p12_into_scratch_keychain(
    keychain_path: &FsPath,
    p12_bytes: &[u8],
    p12_password: &str,
) -> anyhow::Result<()> {
    use security_framework::import_export::Pkcs12ImportOptions;
    use security_framework::os::macos::keychain::CreateOptions;

    let keychain_password = random_secret_hex();
    let mut keychain = CreateOptions::new()
        .password(&keychain_password)
        .create(keychain_path)
        .map_err(|e| {
            anyhow::anyhow!("failed to create temporary keychain for iOS signing validation: {e}")
        })?;
    keychain.unlock(Some(&keychain_password)).map_err(|e| {
        anyhow::anyhow!("failed to unlock temporary keychain for iOS signing validation: {e}")
    })?;

    let imported = Pkcs12ImportOptions::new()
        .passphrase(p12_password)
        .keychain(keychain)
        .import(p12_bytes)
        .map_err(|e| anyhow::anyhow!("failed to import p12 into macOS keychain: {e}"))?;
    if !imported.iter().any(|item| item.identity.is_some()) {
        anyhow::bail!("p12 imported without a usable macOS signing identity");
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn import_p12_into_scratch_keychain(
    _keychain_path: &FsPath,
    _p12_bytes: &[u8],
    _p12_password: &str,
) -> anyhow::Result<()> {
    anyhow::bail!("macOS keychain validation is only available on macOS")
}

/// Re-export a p12 bundle using legacy 3DES+SHA1 encoding that macOS `security import` supports.
/// Takes the existing p12 bytes and password, extracts key+cert via openssl, then re-exports
/// with `-certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg SHA1`.
/// Returns `(new_p12_bytes, new_password)` on success.
async fn reexport_p12_legacy(
    p12_bytes: Vec<u8>,
    p12_password: String,
) -> anyhow::Result<(Vec<u8>, String)> {
    tokio::task::spawn_blocking(move || {
        let scratch = SigningScratch::new()?;
        let (cert_path, key_path) = extract_p12_parts(&scratch, &p12_bytes, &p12_password, false)?;
        export_legacy_p12_blocking(&scratch, &key_path, &cert_path)
    })
    .await
    .map_err(|e| anyhow::anyhow!("reexport_p12_legacy task panicked: {e}"))?
}

fn generate_profile_filename(bundle_id: &str, profile_uuid: Option<&str>) -> String {
    if let Some(uuid) = profile_uuid.filter(|uuid| !uuid.trim().is_empty()) {
        return format!("{uuid}.mobileprovision");
    }
    format!("{bundle_id}.mobileprovision")
}

fn profile_name_for_bundle(bundle_id: &str, export_method: IosExportMethod) -> String {
    let mut compact = bundle_id.replace(|ch: char| !ch.is_ascii_alphanumeric(), "-");
    compact.truncate(32);
    let digest = hex::encode(Sha256::digest(bundle_id.as_bytes()));
    let kind = match export_method {
        IosExportMethod::AdHoc => "adhoc",
        IosExportMethod::AppStore => "appstore",
    };
    format!("oore-{kind}-{compact}-{}", &digest[..32])
}

async fn generate_api_certificate_bundle(
    client: &reqwest::Client,
    creds: &AppleApiCredentials,
) -> Result<GeneratedApiCertificateBundle, ApiFailure> {
    let scratch = Arc::new(SigningScratch::new().map_err(log_internal_err(
        "ios_signing_error",
        "Failed to prepare iOS certificate generation",
    ))?);
    let key_path = scratch.path("key.pem");
    let csr_path = scratch.path("csr.pem");

    // Phase 1: Generate key + CSR (blocking openssl commands)
    let csr_content = {
        let key_path = key_path.clone();
        let csr_path = csr_path.clone();
        tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
            run_openssl_ok(
                &[
                    "genrsa",
                    "-out",
                    key_path.to_string_lossy().as_ref(),
                    "2048",
                ],
                "failed to execute openssl genrsa",
                "Failed to generate iOS private key",
            )?;
            set_strict_permissions(&key_path);
            run_openssl_ok(
                &[
                    "req",
                    "-new",
                    "-key",
                    key_path.to_string_lossy().as_ref(),
                    "-subj",
                    "/CN=Oore CI iOS Distribution",
                    "-out",
                    csr_path.to_string_lossy().as_ref(),
                ],
                "failed to execute openssl req",
                "Failed to generate iOS certificate signing request",
            )?;
            fs::read_to_string(&csr_path)
                .map_err(|e| anyhow::anyhow!("failed to read generated iOS CSR: {e}"))
        })
        .await
        .map_err(log_internal_err(
            "ios_signing_error",
            "Failed to generate iOS certificate key material",
        ))?
        .map_err(|e| {
            error!(error = %e, "failed to generate iOS certificate key material");
            internal_err("ios_signing_error", e.to_string())
        })?
    };

    // Phase 2: Submit CSR to Apple API (async)
    let created_cert =
        apple_api::create_distribution_certificate(client, creds, &csr_content).await?;
    let cert_content = created_cert.certificate_content.as_deref().ok_or_else(|| {
        bad_gateway(
            "apple_api_error",
            "Apple returned certificate without certificate content",
        )
    })?;
    let cert_der = decode_b64(cert_content).map_err(|e| {
        error!(error = %e, "failed to decode Apple certificate content");
        bad_gateway(
            "apple_api_error",
            "Apple returned invalid certificate content",
        )
    })?;

    // Phase 3: Convert cert + export p12 (blocking openssl commands)
    let (mut p12_bytes, mut p12_password) = {
        let scratch = Arc::clone(&scratch);
        tokio::task::spawn_blocking(move || -> anyhow::Result<(Vec<u8>, String)> {
            let cert_der_path =
                scratch.write("cert.der", cert_der, "temporary Apple certificate DER")?;
            let cert_pem_path = scratch.path("cert.pem");
            run_openssl_ok(
                &[
                    "x509",
                    "-inform",
                    "DER",
                    "-in",
                    cert_der_path.to_string_lossy().as_ref(),
                    "-out",
                    cert_pem_path.to_string_lossy().as_ref(),
                ],
                "failed to execute openssl x509 DER conversion",
                "Failed to convert Apple certificate format",
            )?;
            export_legacy_p12_blocking(&scratch, &key_path, &cert_pem_path)
        })
        .await
        .map_err(log_internal_err(
            "ios_signing_error",
            "Failed to export generated iOS certificate bundle",
        ))?
        .map_err(|e| {
            error!(error = %e, "failed to export generated iOS certificate bundle");
            internal_err("ios_signing_error", e.to_string())
        })?
    };

    // Phase 4: Parse p12 metadata & verify macOS keychain import compatibility
    let mut metadata = parse_p12_metadata(p12_bytes.clone(), p12_password.clone())
        .await
        .map_err(log_internal_err(
            "ios_signing_error",
            "Failed to inspect generated iOS certificate metadata",
        ))?;

    if let Err(err) =
        verify_p12_keychain_import_compatibility(p12_bytes.clone(), p12_password.clone()).await
    {
        warn!(
            certificate_id = %created_cert.certificate_id,
            error = %err,
            "generated API certificate bundle failed keychain import; re-exporting with legacy encoding"
        );
        let incompatible = || {
            internal_err(
                "ios_signing_error",
                "Generated iOS certificate bundle is not compatible with macOS keychain import",
            )
        };
        let (reexported_bytes, reexported_password) =
            reexport_p12_legacy(p12_bytes, p12_password)
                .await
                .map_err(|e| {
                    error!(certificate_id = %created_cert.certificate_id, error = %e, "failed to re-export generated API certificate bundle");
                    incompatible()
                })?;
        verify_p12_keychain_import_compatibility(
            reexported_bytes.clone(),
            reexported_password.clone(),
        )
        .await
        .map_err(|e| {
            error!(certificate_id = %created_cert.certificate_id, error = %e, "re-exported generated API certificate bundle still failed keychain import");
            incompatible()
        })?;
        metadata = parse_p12_metadata(reexported_bytes.clone(), reexported_password.clone())
            .await
            .unwrap_or(metadata);
        p12_bytes = reexported_bytes;
        p12_password = reexported_password;
    }

    Ok(GeneratedApiCertificateBundle {
        certificate_id: created_cert.certificate_id,
        p12_base64: encode_b64(&p12_bytes),
        p12_password,
        metadata,
    })
}

async fn load_ios_settings(
    pool: &SqlitePool,
    pipeline_id: &str,
) -> anyhow::Result<Option<IosSigningSettingsRow>> {
    let row = sqlx::query_as::<_, IosSigningSettingsRow>(
        "SELECT id, enabled, mode, team_id, export_method, bundle_ids_json,
                p12_filename, p12_encrypted, p12_password_encrypted, p12_fingerprint, p12_expires_at,
                api_key_id, api_issuer_id, api_private_key_encrypted, shared_api_key_id,
                updated_at, identity_id
         FROM pipeline_ios_signing_settings WHERE pipeline_id = ?1",
    )
    .bind(pipeline_id)
    .fetch_optional(pool)
    .await?;
    Ok(row)
}

async fn load_ios_profiles(
    executor: impl sqlx::SqliteExecutor<'_>,
    pipeline_id: &str,
) -> anyhow::Result<Vec<IosProvisioningProfileRow>> {
    let rows = sqlx::query_as::<_, IosProvisioningProfileRow>(
        "SELECT bundle_id, profile_filename, profile_encrypted, profile_uuid,
                profile_name, team_id, expires_at, checksum
         FROM pipeline_ios_provisioning_profiles
         WHERE pipeline_id = ?1 ORDER BY bundle_id ASC",
    )
    .bind(pipeline_id)
    .fetch_all(executor)
    .await?;
    Ok(rows)
}

async fn prune_ios_profiles(
    executor: impl sqlx::SqliteExecutor<'_>,
    pipeline_id: &str,
    active_bundle_ids: &[String],
) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
        "DELETE FROM pipeline_ios_provisioning_profiles
         WHERE pipeline_id = ?1
           AND NOT EXISTS (
               SELECT 1 FROM json_each(?2)
               WHERE value = pipeline_ios_provisioning_profiles.bundle_id
           )",
    )
    .bind(pipeline_id)
    .bind(encode_bundle_ids(active_bundle_ids))
    .execute(executor)
    .await?;
    Ok(result.rows_affected())
}

async fn load_ios_devices(
    pool: &SqlitePool,
    pipeline_id: &str,
) -> anyhow::Result<Vec<IosDeviceRow>> {
    let rows = sqlx::query_as::<_, IosDeviceRow>(
        "SELECT id, device_id, udid, name, platform, status, added_at, last_synced_at
         FROM pipeline_ios_signing_devices
         WHERE pipeline_id = ?1 ORDER BY added_at DESC",
    )
    .bind(pipeline_id)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

fn profile_row_to_summary(row: &IosProvisioningProfileRow) -> IosProvisioningProfileSummary {
    IosProvisioningProfileSummary {
        bundle_id: row.bundle_id.clone(),
        has_profile: row.profile_encrypted.is_some(),
        profile_filename: row.profile_filename.clone(),
        profile_uuid: row.profile_uuid.clone(),
        profile_name: row.profile_name.clone(),
        team_id: row.team_id.clone(),
        expires_at: row.expires_at,
        checksum: row.checksum.clone(),
    }
}

fn device_row_to_contract(row: IosDeviceRow) -> RegisteredIosDevice {
    RegisteredIosDevice {
        id: row.id,
        device_id: row.device_id,
        udid: row.udid,
        name: row.name,
        platform: row.platform,
        status: row.status,
        added_at: row.added_at,
        last_synced_at: row.last_synced_at,
    }
}

fn default_ios_signing_response(pipeline_id: String) -> PipelineIosSigningResponse {
    PipelineIosSigningResponse {
        pipeline_id,
        enabled: false,
        mode: IosSigningMode::Manual,
        team_id: None,
        export_method: IosExportMethod::AdHoc,
        bundle_ids: Vec::new(),
        has_p12: false,
        p12_filename: None,
        p12_fingerprint: None,
        p12_expires_at: None,
        has_p12_password: false,
        has_api_key: false,
        api_key_id: None,
        api_issuer_id: None,
        shared_api_key: None,
        provisioning_profiles: Vec::new(),
        updated_at: None,
        identity_id: None,
        identity_name: None,
    }
}

async fn build_public_response(
    pool: &SqlitePool,
    pipeline_id: &str,
) -> anyhow::Result<PipelineIosSigningResponse> {
    let settings = load_ios_settings(pool, pipeline_id).await?;
    let profiles = load_ios_profiles(pool, pipeline_id).await?;
    let Some(settings) = settings else {
        return Ok(default_ios_signing_response(pipeline_id.to_string()));
    };
    let shared_api_key = match settings.shared_api_key_id.as_deref() {
        Some(id) => app_store_connect_keys::load_summary(pool, id).await?,
        None => None,
    };
    let identity_name =
        crate::signing_identities::identity_name(pool, settings.identity_id.as_deref()).await?;

    Ok(PipelineIosSigningResponse {
        pipeline_id: pipeline_id.to_string(),
        enabled: settings.enabled != 0,
        mode: parse_mode(&settings.mode),
        team_id: settings.team_id,
        export_method: IosExportMethod::from_stored(&settings.export_method),
        bundle_ids: parse_bundle_ids(&settings.bundle_ids_json),
        has_p12: settings.p12_encrypted.is_some(),
        p12_filename: settings.p12_filename,
        p12_fingerprint: settings.p12_fingerprint,
        p12_expires_at: settings.p12_expires_at,
        has_p12_password: settings.p12_password_encrypted.is_some(),
        has_api_key: settings.api_private_key_encrypted.is_some(),
        api_key_id: settings.api_key_id,
        api_issuer_id: settings.api_issuer_id,
        shared_api_key,
        provisioning_profiles: profiles.iter().map(profile_row_to_summary).collect(),
        updated_at: Some(settings.updated_at),
        identity_id: settings.identity_id,
        identity_name,
    })
}

fn validate_udid(udid: &str) -> bool {
    if udid.is_empty() || udid.len() > MAX_UDID_LEN {
        return false;
    }
    udid.chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
}

fn device_cache_store_error(error: impl std::fmt::Display, operation: &'static str) -> ApiFailure {
    error!(%error, operation, "failed to persist cached Apple iOS devices");
    internal_err("store_error", "Failed to persist synced iOS device cache")
}

/// The API key the pipeline uses: the shared key when one is selected,
/// otherwise its own.
async fn load_api_credentials(
    pool: &SqlitePool,
    settings: &IosSigningSettingsRow,
    encryption_key: &[u8],
) -> anyhow::Result<Option<AppleApiCredentials>> {
    if let Some(id) = settings.shared_api_key_id.as_deref() {
        return app_store_connect_keys::load_credentials(pool, encryption_key, id).await;
    }
    let (Some(key_id), Some(issuer_id), Some(private_key_encrypted)) = (
        settings.api_key_id.clone(),
        settings.api_issuer_id.clone(),
        settings.api_private_key_encrypted.clone(),
    ) else {
        return Ok(None);
    };
    let private_key_pem = crypto::decrypt(&private_key_encrypted, encryption_key)?;
    Ok(Some(AppleApiCredentials {
        key_id,
        issuer_id,
        private_key_pem,
    }))
}

async fn upsert_ios_device_row<'e, E: sqlx::Executor<'e, Database = sqlx::Sqlite>>(
    executor: E,
    row_id: &str,
    pipeline_id: &str,
    udid: &str,
    remote: &apple_api::AppleDeviceRecord,
    now: i64,
    actor_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO pipeline_ios_signing_devices (
            id, pipeline_id, device_id, udid, name, platform, status,
            added_at, last_synced_at, created_by, updated_by, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?9, ?8, ?8)
         ON CONFLICT(pipeline_id, udid) DO UPDATE SET
            device_id = excluded.device_id,
            name = excluded.name,
            platform = excluded.platform,
            status = excluded.status,
            last_synced_at = excluded.last_synced_at,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at",
    )
    .bind(row_id)
    .bind(pipeline_id)
    .bind(&remote.device_id)
    .bind(udid)
    .bind(&remote.name)
    .bind(&remote.platform)
    .bind(&remote.status)
    .bind(now)
    .bind(actor_id)
    .execute(executor)
    .await?;
    Ok(())
}

async fn upsert_cached_apple_devices(
    pool: &SqlitePool,
    pipeline_id: &str,
    actor_id: &str,
    devices: &[apple_api::AppleDeviceRecord],
) -> Result<(), ApiFailure> {
    let existing = load_ios_devices(pool, pipeline_id)
        .await
        .map_err(|error| device_cache_store_error(error, "load"))?;
    let mut existing_by_udid: HashMap<String, String> = existing
        .into_iter()
        .map(|row| (row.udid.to_uppercase(), row.id))
        .collect();
    let now = now_unix();
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| device_cache_store_error(error, "begin transaction"))?;

    for remote in devices {
        let udid = remote.udid.to_uppercase();
        let row_id = existing_by_udid
            .remove(&udid)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        upsert_ios_device_row(
            &mut *transaction,
            &row_id,
            pipeline_id,
            &udid,
            remote,
            now,
            actor_id,
        )
        .await
        .map_err(|error| device_cache_store_error(error, "upsert"))?;
    }

    transaction
        .commit()
        .await
        .map_err(|error| device_cache_store_error(error, "commit transaction"))?;
    Ok(())
}

struct StoredP12State {
    p12_base64: Option<String>,
    password: Option<String>,
    metadata: Option<ParsedP12Metadata>,
    was_reexported: bool,
}

async fn inspect_stored_p12(
    pipeline_id: &str,
    mode: IosSigningMode,
    mut p12_base64: Option<String>,
    mut password: Option<String>,
    warnings: &mut Vec<String>,
) -> Result<StoredP12State, ApiFailure> {
    let is_api = matches!(mode, IosSigningMode::Api);
    fn discard(warnings: &mut Vec<String>, warning: &str) -> StoredP12State {
        warnings.push(warning.to_string());
        StoredP12State {
            p12_base64: None,
            password: None,
            metadata: None,
            was_reexported: false,
        }
    }

    if is_api && (p12_base64.is_some() ^ password.is_some()) {
        warn!(pipeline_id = %pipeline_id, "stored API-mode p12 material is incomplete; forcing certificate regeneration");
        return Ok(discard(
            warnings,
            "Stored API-mode iOS certificate material was incomplete and will be regenerated",
        ));
    }

    let (Some(b64), Some(pw)) = (p12_base64.as_deref(), password.as_deref()) else {
        return Ok(StoredP12State {
            p12_base64,
            password,
            metadata: None,
            was_reexported: false,
        });
    };

    let p12_bytes = match decode_b64(b64) {
        Ok(bytes) => bytes,
        Err(e) if is_api => {
            warn!(pipeline_id = %pipeline_id, error = %e, "stored API-mode p12 payload is invalid; forcing certificate regeneration");
            return Ok(discard(
                warnings,
                "Stored API-mode iOS certificate payload was invalid and has been discarded",
            ));
        }
        Err(e) => {
            error!(error = %e, "invalid stored iOS p12 base64");
            return Err(internal_err(
                "invalid_state",
                "Stored iOS certificate material is invalid",
            ));
        }
    };
    if p12_bytes.is_empty() {
        return Ok(StoredP12State {
            p12_base64,
            password,
            metadata: None,
            was_reexported: false,
        });
    }

    let mut metadata = match parse_p12_metadata(p12_bytes.clone(), pw.to_string()).await {
        Ok(meta) => meta,
        Err(e) if is_api => {
            warn!(pipeline_id = %pipeline_id, error = %e, "stored API-mode p12/password pair is invalid; forcing certificate regeneration");
            return Ok(discard(
                warnings,
                "Stored API-mode iOS certificate password did not match certificate payload and has been discarded",
            ));
        }
        Err(e) => {
            error!(error = %e, "failed to inspect stored iOS p12 metadata");
            return Err(internal_err(
                "invalid_state",
                "Stored iOS certificate metadata could not be inspected",
            ));
        }
    };

    let mut was_reexported = false;
    if is_api
        && let Err(e) =
            verify_p12_keychain_import_compatibility(p12_bytes.clone(), pw.to_string()).await
    {
        warn!(pipeline_id = %pipeline_id, error = %e, "stored API-mode p12 fails macOS keychain import; attempting re-export with legacy encoding");
        let (new_bytes, new_password) = match reexport_p12_legacy(p12_bytes, pw.to_string()).await {
            Ok(pair) => pair,
            Err(e2) => {
                warn!(pipeline_id = %pipeline_id, error = %e2, "failed to re-export p12 with legacy encoding; forcing certificate regeneration");
                return Ok(discard(
                    warnings,
                    "Stored API-mode iOS certificate uses incompatible encoding and will be regenerated",
                ));
            }
        };
        if let Err(e2) =
            verify_p12_keychain_import_compatibility(new_bytes.clone(), new_password.clone()).await
        {
            warn!(pipeline_id = %pipeline_id, error = %e2, "re-exported p12 still fails keychain import; forcing certificate regeneration");
            return Ok(discard(
                warnings,
                "Stored API-mode iOS certificate could not be re-encoded for macOS compatibility and will be regenerated",
            ));
        }
        p12_base64 = Some(encode_b64(&new_bytes));
        metadata = parse_p12_metadata(new_bytes, new_password.clone())
            .await
            .unwrap_or(metadata);
        password = Some(new_password);
        was_reexported = true;
        warnings.push("Re-exported stored iOS certificate with macOS-compatible encoding".into());
    }

    info!(
        pipeline_id = %pipeline_id,
        mode = mode_str(mode),
        expires_at = ?metadata.expires_at,
        serial = ?metadata.serial_number.as_deref(),
        "inspected stored iOS certificate before asset sync"
    );

    if is_api && metadata.expires_at.is_some_and(|exp| exp <= now_unix()) {
        warn!(pipeline_id = %pipeline_id, "stored API-mode iOS certificate is expired; forcing certificate regeneration");
        return Ok(discard(
            warnings,
            "Stored API-mode iOS certificate has expired and will be regenerated",
        ));
    }

    Ok(StoredP12State {
        p12_base64,
        password,
        metadata: Some(metadata),
        was_reexported,
    })
}

async fn sync_ios_signing_assets(
    pool: &SqlitePool,
    encryption_key: &[u8],
    pipeline_id: &str,
    settings: &IosSigningSettingsRow,
    actor_id: &str,
    creds: &AppleApiCredentials,
) -> Result<(usize, Vec<String>), ApiFailure> {
    let bundle_ids = parse_bundle_ids(&settings.bundle_ids_json);
    if bundle_ids.is_empty() {
        return Err(bad_request(
            "invalid_state",
            "iOS signing sync requires at least one configured bundle identifier",
        ));
    }

    let client = reqwest::Client::new();
    let remote_devices = apple_api::list_devices(&client, creds).await?;
    let bundle_by_identifier: HashMap<String, apple_api::AppleBundleIdRecord> =
        apple_api::list_bundle_ids(&client, creds, &bundle_ids)
            .await?
            .into_iter()
            .map(|record| (record.identifier.clone(), record))
            .collect();

    let missing_bundle_ids: Vec<&str> = bundle_ids
        .iter()
        .filter(|id| !bundle_by_identifier.contains_key(id.as_str()))
        .map(String::as_str)
        .collect();
    if !missing_bundle_ids.is_empty() {
        return Err(bad_request(
            "invalid_state",
            format!(
                "These bundle identifiers are not available in Apple Developer account: {}",
                missing_bundle_ids.join(", ")
            ),
        ));
    }

    let cert_records = apple_api::list_distribution_certificates(&client, creds).await?;
    let mut warnings = Vec::new();
    let mode = parse_mode(&settings.mode);

    let existing_p12 = decrypt_secret(
        settings.p12_encrypted.as_deref(),
        encryption_key,
        "Failed to load stored iOS certificate material",
    )?;
    let existing_password = decrypt_secret(
        settings.p12_password_encrypted.as_deref(),
        encryption_key,
        "Failed to load stored iOS certificate password",
    )?;

    let stored = inspect_stored_p12(
        pipeline_id,
        mode,
        existing_p12,
        existing_password,
        &mut warnings,
    )
    .await?;

    let mut selected_certificate_id = stored
        .metadata
        .as_ref()
        .and_then(|meta| meta.serial_number.as_deref())
        .and_then(|serial| find_matching_cert_id(&cert_records, serial));

    let should_generate_cert = selected_certificate_id.is_none()
        && matches!(mode, IosSigningMode::Api)
        && (stored.p12_base64.is_none() || stored.password.is_none() || stored.metadata.is_some());

    // The certificate is stored on this pipeline before any profile is
    // generated, so a failure below never leaves Apple holding a certificate
    // whose private key is gone.
    let mut generated_certificate = None;
    if should_generate_cert {
        let authority = AppleTeamCertificates {
            client: &client,
            creds,
        };
        let certificate = obtain_team_certificate(
            pool,
            encryption_key,
            settings,
            actor_id,
            &creds.issuer_id,
            &authority,
            &mut warnings,
        )
        .await?;
        selected_certificate_id = Some(certificate.certificate_id.clone());
        generated_certificate = Some(certificate);
    }

    if selected_certificate_id.is_none() {
        if stored.metadata.is_some() && matches!(mode, IosSigningMode::Hybrid) {
            return Err(bad_request(
                "invalid_state",
                "Stored hybrid-mode p12 certificate does not match any Apple IOS_DISTRIBUTION certificate; upload matching material or switch to API mode and sync",
            ));
        }
        if stored.metadata.is_some() && generated_certificate.is_none() {
            return Err(bad_request(
                "invalid_state",
                "Stored iOS p12 certificate does not match any Apple distribution certificate and no replacement certificate could be generated",
            ));
        }
        selected_certificate_id = cert_records.first().map(|r| r.certificate_id.clone());
    }

    let Some(certificate_id) = selected_certificate_id else {
        return Err(bad_request(
            "invalid_state",
            "No iOS distribution certificate is available in Apple account for profile generation",
        ));
    };

    if matches!(mode, IosSigningMode::Api)
        && stored.p12_base64.is_none()
        && generated_certificate.is_none()
    {
        warnings.push(
            "No local iOS .p12 certificate bundle is stored for API mode; profile sync can proceed but signed iOS builds may fail until certificate material is available".to_string(),
        );
    }

    let export_method = IosExportMethod::from_stored(&settings.export_method);
    let enabled_device_ids: Vec<String> = match export_method {
        IosExportMethod::AdHoc => remote_devices
            .iter()
            .filter(|device| device.status.eq_ignore_ascii_case("ENABLED"))
            .map(|device| device.device_id.clone())
            .collect(),
        // App Store profiles must not list devices.
        IosExportMethod::AppStore => Vec::new(),
    };
    if export_method == IosExportMethod::AdHoc && enabled_device_ids.is_empty() {
        warnings.push(
            "No enabled Apple devices found; generated profiles may not install on devices"
                .to_string(),
        );
    }

    let (generated_profiles, profile_warnings) = generate_ios_profiles(
        &client,
        creds,
        &bundle_ids,
        &bundle_by_identifier,
        &certificate_id,
        &enabled_device_ids,
        export_method,
    )
    .await?;
    warnings.extend(profile_warnings);

    if stored.was_reexported
        && generated_certificate.is_none()
        && let Some((p12_base64, password)) =
            stored.p12_base64.as_deref().zip(stored.password.as_deref())
    {
        persist_reexported_ios_certificate(pool, encryption_key, settings, p12_base64, password)
            .await?;
    }

    persist_generated_ios_profiles(
        pool,
        encryption_key,
        pipeline_id,
        settings.team_id.as_deref(),
        actor_id,
        generated_profiles,
    )
    .await?;

    prune_ios_profiles(pool, pipeline_id, &bundle_ids)
        .await
        .map_err(map_store_error(
            "Failed to reconcile generated provisioning profiles",
        ))?;

    upsert_cached_apple_devices(pool, pipeline_id, actor_id, &remote_devices).await?;

    Ok((bundle_ids.len(), warnings))
}

async fn persist_reexported_ios_certificate(
    pool: &SqlitePool,
    encryption_key: &[u8],
    settings: &IosSigningSettingsRow,
    p12_base64: &str,
    password: &str,
) -> Result<(), ApiFailure> {
    let p12_encrypted = encrypt_secret(
        p12_base64,
        encryption_key,
        "Failed to persist iOS certificate material",
    )?;
    let password_encrypted = encrypt_secret(
        password,
        encryption_key,
        "Failed to persist iOS certificate material",
    )?;
    let fingerprint = decode_b64(p12_base64)
        .ok()
        .map(|bytes| hex::encode(Sha256::digest(bytes)));
    sqlx::query(
        "UPDATE pipeline_ios_signing_settings
         SET p12_encrypted = ?1, p12_password_encrypted = ?2, p12_fingerprint = ?3, updated_at = ?4
         WHERE id = ?5",
    )
    .bind(p12_encrypted)
    .bind(password_encrypted)
    .bind(fingerprint)
    .bind(now_unix())
    .bind(&settings.id)
    .execute(pool)
    .await
    .map_err(map_store_error(
        "Failed to persist iOS certificate material",
    ))?;
    Ok(())
}

async fn store_api_certificate(
    pool: &SqlitePool,
    encryption_key: &[u8],
    settings_id: &str,
    actor_id: &str,
    certificate: &GeneratedApiCertificateBundle,
) -> Result<(), ApiFailure> {
    let p12_encrypted = encrypt_secret(
        &certificate.p12_base64,
        encryption_key,
        "Failed to persist iOS certificate material",
    )?;
    let password_encrypted = encrypt_secret(
        &certificate.p12_password,
        encryption_key,
        "Failed to persist iOS certificate material",
    )?;
    sqlx::query(
        "UPDATE pipeline_ios_signing_settings
         SET p12_filename = 'ios-distribution-api.p12',
             p12_encrypted = ?1, p12_password_encrypted = ?2, p12_fingerprint = ?3,
             p12_expires_at = ?4, updated_by = ?5, updated_at = ?6
         WHERE id = ?7",
    )
    .bind(p12_encrypted)
    .bind(password_encrypted)
    .bind(certificate.metadata.fingerprint.as_deref())
    .bind(certificate.metadata.expires_at)
    .bind(actor_id)
    .bind(now_unix())
    .bind(settings_id)
    .execute(pool)
    .await
    .map_err(map_store_error(
        "Failed to persist iOS certificate material",
    ))?;
    Ok(())
}

/// Lists and creates an Apple team's distribution certificates.
trait TeamCertificateAuthority {
    async fn list(&self) -> Result<Vec<apple_api::AppleCertificateRecord>, ApiFailure>;
    async fn create(&self) -> Result<GeneratedApiCertificateBundle, ApiFailure>;
}

struct AppleTeamCertificates<'a> {
    client: &'a reqwest::Client,
    creds: &'a AppleApiCredentials,
}

impl TeamCertificateAuthority for AppleTeamCertificates<'_> {
    async fn list(&self) -> Result<Vec<apple_api::AppleCertificateRecord>, ApiFailure> {
        apple_api::list_distribution_certificates(self.client, self.creds).await
    }

    async fn create(&self) -> Result<GeneratedApiCertificateBundle, ApiFailure> {
        generate_api_certificate_bundle(self.client, self.creds).await
    }
}

/// One lock per Apple team, so pipelines syncing at the same time cannot each
/// create a certificate.
fn team_certificate_lock(issuer_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: LazyLock<StdMutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
        LazyLock::new(Default::default);
    LOCKS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(issuer_id.to_string())
        .or_default()
        .clone()
}

/// A certificate that another API-mode pipeline of the same Apple team created
/// and that Apple still lists.
async fn find_team_certificate(
    pool: &SqlitePool,
    encryption_key: &[u8],
    settings_id: &str,
    issuer_id: &str,
    records: &[apple_api::AppleCertificateRecord],
) -> Result<Option<GeneratedApiCertificateBundle>, ApiFailure> {
    let candidates: Vec<(String, String)> = sqlx::query_as(
        "SELECT s.p12_encrypted, s.p12_password_encrypted
         FROM pipeline_ios_signing_settings s
         LEFT JOIN app_store_connect_keys k ON k.id = s.shared_api_key_id
         WHERE s.id != ?1
           AND s.mode = 'api'
           AND s.p12_encrypted IS NOT NULL
           AND s.p12_password_encrypted IS NOT NULL
           AND CASE WHEN k.id IS NULL THEN s.api_issuer_id ELSE k.issuer_id END = ?2
         ORDER BY s.updated_at DESC",
    )
    .bind(settings_id)
    .bind(issuer_id)
    .fetch_all(pool)
    .await
    .map_err(map_store_error("Failed to load iOS certificate material"))?;

    for (p12_encrypted, password_encrypted) in candidates {
        let (Ok(p12_base64), Ok(p12_password)) = (
            crypto::decrypt(&p12_encrypted, encryption_key),
            crypto::decrypt(&password_encrypted, encryption_key),
        ) else {
            continue;
        };
        let Ok(p12_bytes) = decode_b64(&p12_base64) else {
            continue;
        };
        let Ok(metadata) = parse_p12_metadata(p12_bytes, p12_password.clone()).await else {
            continue;
        };
        if metadata.expires_at.is_some_and(|exp| exp <= now_unix()) {
            continue;
        }
        let Some(certificate_id) = metadata
            .serial_number
            .as_deref()
            .and_then(|serial| find_matching_cert_id(records, serial))
        else {
            continue;
        };
        return Ok(Some(GeneratedApiCertificateBundle {
            certificate_id,
            p12_base64,
            p12_password,
            metadata,
        }));
    }
    Ok(None)
}

/// Gives an API-mode pipeline a distribution certificate and stores it on the
/// pipeline: the team's existing one when another pipeline has it, otherwise
/// a new one from Apple. Apple allows only a few per team.
async fn obtain_team_certificate(
    pool: &SqlitePool,
    encryption_key: &[u8],
    settings: &IosSigningSettingsRow,
    actor_id: &str,
    issuer_id: &str,
    authority: &impl TeamCertificateAuthority,
    warnings: &mut Vec<String>,
) -> Result<GeneratedApiCertificateBundle, ApiFailure> {
    let lock = team_certificate_lock(issuer_id);
    let _team = lock.lock().await;

    // Listed under the lock, so a certificate another sync just created counts.
    let records = authority.list().await?;
    if let Some(certificate) =
        find_team_certificate(pool, encryption_key, &settings.id, issuer_id, &records).await?
    {
        store_api_certificate(pool, encryption_key, &settings.id, actor_id, &certificate).await?;
        warnings.push(
            "Reused the team's iOS distribution certificate from another pipeline".to_string(),
        );
        return Ok(certificate);
    }

    let certificate = authority.create().await?;
    if let Err(error) =
        store_api_certificate(pool, encryption_key, &settings.id, actor_id, &certificate).await
    {
        error!(
            certificate_id = %certificate.certificate_id,
            "created an Apple distribution certificate but could not store it"
        );
        return Err(error);
    }
    warnings.push("Generated a new iOS distribution certificate bundle".to_string());
    Ok(certificate)
}

async fn generate_ios_profiles(
    client: &reqwest::Client,
    creds: &AppleApiCredentials,
    bundle_ids: &[String],
    bundle_records: &HashMap<String, apple_api::AppleBundleIdRecord>,
    certificate_id: &str,
    device_ids: &[String],
    export_method: IosExportMethod,
) -> Result<(Vec<GeneratedIosProfile>, Vec<String>), ApiFailure> {
    let mut profiles = Vec::with_capacity(bundle_ids.len());
    let mut warnings = Vec::new();
    let certificate_ids = [certificate_id.to_string()];
    for bundle_id in bundle_ids {
        let bundle_record = bundle_records.get(bundle_id).ok_or_else(|| {
            bad_request(
                "invalid_state",
                format!("Bundle identifier '{bundle_id}' is not available in Apple account"),
            )
        })?;
        let created = apple_api::create_profile(
            client,
            creds,
            apple_api::profile_type_for_export(export_method),
            &profile_name_for_bundle(bundle_id, export_method),
            &bundle_record.bundle_id_id,
            &certificate_ids,
            device_ids,
        )
        .await?;
        let content = created.profile_content.as_deref().ok_or_else(|| {
            bad_gateway(
                "apple_api_error",
                format!("Apple profile for '{bundle_id}' has no content"),
            )
        })?;
        let bytes = decode_b64(content).map_err(|error| {
            error!(%error, %bundle_id, "failed to decode Apple profile content");
            bad_gateway(
                "apple_api_error",
                format!("Apple returned invalid profile content for '{bundle_id}'"),
            )
        })?;
        if bytes.is_empty() || bytes.len() > MAX_PROFILE_BYTES {
            return Err(bad_gateway(
                "apple_api_error",
                format!("Apple profile for '{bundle_id}' has an invalid size"),
            ));
        }

        let parsed = match parse_provisioning_profile(bytes.clone()).await {
            Ok(parsed) if parsed.bundle_id == *bundle_id || parsed.bundle_id == "*" => Some(parsed),
            Ok(parsed) => {
                return Err(bad_gateway(
                    "apple_api_error",
                    format!(
                        "Generated profile for '{bundle_id}' contains bundle '{}'",
                        parsed.bundle_id
                    ),
                ));
            }
            Err(error) => {
                warn!(%bundle_id, %error, "failed to parse generated profile; using Apple metadata");
                warnings.push(format!(
                    "Generated profile for '{bundle_id}' could not be parsed locally"
                ));
                None
            }
        };
        profiles.push((bundle_id.clone(), bytes, parsed, created));
    }
    Ok((profiles, warnings))
}

struct IosProfileRowUpsert<'a> {
    pipeline_id: &'a str,
    bundle_id: String,
    filename: Option<String>,
    encrypted: Option<String>,
    profile_uuid: Option<String>,
    profile_name: Option<String>,
    team_id: Option<String>,
    expires_at: Option<i64>,
    checksum: String,
    actor_id: &'a str,
    now: i64,
}

async fn upsert_ios_profile_row<'e, E: sqlx::Executor<'e, Database = sqlx::Sqlite>>(
    executor: E,
    row: IosProfileRowUpsert<'_>,
    error_message: &'static str,
) -> Result<(), ApiFailure> {
    sqlx::query(
        "INSERT INTO pipeline_ios_provisioning_profiles (
            id, pipeline_id, bundle_id, profile_filename, profile_encrypted,
            profile_uuid, profile_name, team_id, expires_at, checksum,
            created_by, updated_by, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12, ?12)
         ON CONFLICT(pipeline_id, bundle_id) DO UPDATE SET
            profile_filename = excluded.profile_filename,
            profile_encrypted = excluded.profile_encrypted,
            profile_uuid = excluded.profile_uuid,
            profile_name = excluded.profile_name,
            team_id = excluded.team_id,
            expires_at = excluded.expires_at,
            checksum = excluded.checksum,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(row.pipeline_id)
    .bind(row.bundle_id)
    .bind(row.filename)
    .bind(row.encrypted)
    .bind(row.profile_uuid)
    .bind(row.profile_name)
    .bind(row.team_id)
    .bind(row.expires_at)
    .bind(row.checksum)
    .bind(row.actor_id)
    .bind(row.now)
    .execute(executor)
    .await
    .map_err(map_store_error(error_message))?;
    Ok(())
}

async fn persist_generated_ios_profiles(
    pool: &SqlitePool,
    encryption_key: &[u8],
    pipeline_id: &str,
    fallback_team_id: Option<&str>,
    actor_id: &str,
    profiles: Vec<GeneratedIosProfile>,
) -> Result<(), ApiFailure> {
    let now = now_unix();
    for (bundle_id, bytes, parsed, created) in profiles {
        let encrypted = encrypt_secret(
            &encode_b64(&bytes),
            encryption_key,
            "Failed to encrypt generated iOS provisioning profile",
        )?;
        let checksum = hex::encode(Sha256::digest(&bytes));
        let profile_uuid = parsed
            .as_ref()
            .and_then(|p| p.profile_uuid.clone())
            .or(created.uuid);
        let profile_name = parsed
            .as_ref()
            .and_then(|p| p.profile_name.clone())
            .or(Some(created.name));
        let expires_at = parsed.as_ref().and_then(|p| p.expires_at).or_else(|| {
            created
                .expiration_date
                .as_deref()
                .and_then(parse_rfc3339_ts)
        });
        let team_id = parsed
            .and_then(|p| p.team_id)
            .or_else(|| fallback_team_id.map(str::to_string));
        let filename = generate_profile_filename(&bundle_id, profile_uuid.as_deref());

        upsert_ios_profile_row(
            pool,
            IosProfileRowUpsert {
                pipeline_id,
                bundle_id,
                filename: Some(filename),
                encrypted,
                profile_uuid,
                profile_name,
                team_id,
                expires_at,
                checksum,
                actor_id,
                now,
            },
            "Failed to persist generated provisioning profile",
        )
        .await?;
    }
    Ok(())
}

async fn require_pipeline_manage(
    pool: &SqlitePool,
    auth: &AuthUser,
    pipeline_id: &str,
    store_err_msg: &'static str,
) -> Result<(), ApiFailure> {
    require_pipeline_project_permission(
        pool,
        &auth.0.user_id,
        &auth.0.role,
        &auth.0.auth_source,
        pipeline_id,
        ProjectPermission::ManagePipelines,
    )
    .await?;
    if !crate::util::pipeline_exists(pool, pipeline_id)
        .await
        .map_err(map_store_error(store_err_msg))?
    {
        return Err(not_found("not_found", "Pipeline not found"));
    }
    Ok(())
}

async fn audit_pipeline_event(
    pool: &SqlitePool,
    actor_id: &str,
    action: &str,
    pipeline_id: &str,
    details: serde_json::Value,
) {
    let serialized = details.to_string();
    crate::store::audit_event(
        pool,
        Some(actor_id),
        action,
        "pipeline",
        Some(pipeline_id),
        Some(&serialized),
    )
    .await;
}

async fn load_pipeline_api_context(
    pool: &SqlitePool,
    encryption_key: &[u8],
    pipeline_id: &str,
    store_err_msg: &'static str,
    missing_creds_msg: &'static str,
) -> Result<(IosSigningSettingsRow, AppleApiCredentials), ApiFailure> {
    let settings = load_ios_settings(pool, pipeline_id)
        .await
        .map_err(map_store_error(store_err_msg))?
        .ok_or_else(|| {
            bad_request(
                "invalid_state",
                "iOS signing is not configured for this pipeline",
            )
        })?;
    let creds = load_api_credentials(pool, &settings, encryption_key)
        .await
        .map_err(log_internal_err(
            "decryption_error",
            "Failed to decrypt App Store Connect credentials",
        ))?
        .ok_or_else(|| bad_request("invalid_state", missing_creds_msg))?;
    Ok((settings, creds))
}

pub async fn get_pipeline_ios_signing(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(pipeline_id): Path<String>,
) -> ApiResult<PipelineIosSigningResponse> {
    require_pipeline_manage(
        &state.db,
        &auth,
        &pipeline_id,
        "Failed to load iOS signing settings",
    )
    .await?;
    build_public_response(&state.db, &pipeline_id)
        .await
        .map_err(map_store_error("Failed to load iOS signing settings"))
        .map(Json)
}

pub async fn update_pipeline_ios_signing(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(pipeline_id): Path<String>,
    Json(req): Json<UpdatePipelineIosSigningRequest>,
) -> ApiResult<PipelineIosSigningResponse> {
    require_pipeline_manage(
        &state.db,
        &auth,
        &pipeline_id,
        "Failed to save iOS signing settings",
    )
    .await?;

    let saved = save_ios_signing(
        &state.db,
        &state.encryption_key,
        &pipeline_id,
        &auth.0.user_id,
        req,
    )
    .await?;
    // A certificate uploaded here goes into the app's signing library.
    if let Err(e) = crate::signing_adoption::adopt_pipeline_signing(
        &state.db,
        &state.encryption_key,
        Some(&pipeline_id),
    )
    .await
    {
        error!(error = %e, "failed to add the uploaded certificate to the signing library");
    }

    audit_pipeline_event(
        &state.db,
        &auth.0.user_id,
        "pipeline_ios_signing_updated",
        &pipeline_id,
        serde_json::json!({
            "pipeline_id": &pipeline_id,
            "updated_by": &auth.0.email,
            "enabled": saved.enabled,
            "mode": mode_str(saved.mode),
            "export_method": saved.export_method.as_str(),
            "bundle_ids": saved.bundle_ids,
            "shared_api_key_id": saved.shared_api_key_id,
        }),
    )
    .await;

    info!(
        pipeline_id = %pipeline_id,
        actor = %auth.0.email,
        "updated pipeline iOS signing settings"
    );

    build_public_response(&state.db, &pipeline_id)
        .await
        .map_err(map_store_error("Failed to load iOS signing settings"))
        .map(Json)
}

/// What a saved iOS signing update changed, for the audit log.
struct SavedIosSigning {
    enabled: bool,
    mode: IosSigningMode,
    export_method: IosExportMethod,
    bundle_ids: Vec<String>,
    shared_api_key_id: Option<String>,
}

fn ios_signing_store_error(error: impl std::fmt::Display, context: &'static str) -> ApiFailure {
    error!(%error, "{context}");
    internal_err("store_error", "Failed to save iOS signing settings")
}

/// Validates the whole update, then writes the settings and profiles in one
/// transaction, so a rejected request leaves the pipeline as it was.
async fn save_ios_signing(
    pool: &SqlitePool,
    encryption_key: &[u8],
    pipeline_id: &str,
    actor_id: &str,
    req: UpdatePipelineIosSigningRequest,
) -> Result<SavedIosSigning, ApiFailure> {
    let now = now_unix();
    let settings_existing = load_ios_settings(pool, pipeline_id)
        .await
        .map_err(map_store_error("Failed to save iOS signing settings"))?;
    let previous_export_method = settings_existing
        .as_ref()
        .map(|s| IosExportMethod::from_stored(&s.export_method));
    let mut cur = settings_existing.unwrap_or_default();

    let bundle_ids = sanitize_bundle_ids(&req.bundle_ids).map_err(|e| {
        bad_request(
            "invalid_bundle_ids",
            format!("Invalid bundle identifiers: {e}"),
        )
    })?;
    let export_method = req
        .export_method
        .or(previous_export_method)
        .unwrap_or_default();
    let team_id = trim_opt(req.team_id.clone());

    // Manual mode signs with a library identity, which sets the team,
    // export method and bundle IDs. A certificate upload replaces the pick;
    // the upload is added to the library after the save.
    let uploads_certificate = req.certificate.as_ref().is_some_and(|cert| {
        cert.p12_base64
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
    });
    let identity_id = if uploads_certificate || !matches!(req.mode, IosSigningMode::Manual) {
        None
    } else {
        match req.identity_id.as_deref().map(str::trim) {
            Some("") => None,
            Some(id) => Some(id.to_string()),
            None => cur.identity_id.take(),
        }
    };
    let picked = match identity_id.as_deref() {
        Some(id) => Some(
            crate::signing_identities::pick_for_pipeline(
                pool,
                pipeline_id,
                id,
                oore_contract::SigningIdentityKind::IosDistribution,
            )
            .await?,
        ),
        None => None,
    };
    let (team_id, export_method, bundle_ids) = match &picked {
        Some(p) => (
            p.team_id.clone(),
            p.export_method.unwrap_or(export_method),
            p.bundle_ids.clone(),
        ),
        None => (team_id, export_method, bundle_ids),
    };
    let identity_id = picked.map(|p| p.id);

    if req.enabled {
        let Some(team_id_value) = team_id.as_deref() else {
            return Err(bad_request(
                "invalid_input",
                "team_id is required when iOS signing is enabled",
            ));
        };
        if !is_valid_team_id(team_id_value) {
            return Err(bad_request(
                "invalid_input",
                "team_id must contain uppercase letters and digits only",
            ));
        }
    }

    let mut uploaded_p12_bytes: Option<Vec<u8>> = None;
    let mut uploaded_p12_password: Option<String> = None;

    if let Some(cert) = req.certificate.clone() {
        if let Some(filename) = trim_opt(cert.p12_filename) {
            cur.p12_filename = Some(validate_materialized_filename(filename, "p12_filename")?);
        }
        if let Some(p12_payload) = trim_opt(cert.p12_base64) {
            let p12_bytes = decode_bounded_b64(
                &p12_payload,
                MAX_P12_BYTES,
                "invalid_certificate",
                "Invalid base64 for iOS .p12 certificate",
                format!("iOS .p12 must be between 1 and {MAX_P12_BYTES} bytes"),
            )?;
            cur.p12_encrypted = encrypt_secret(
                &encode_b64(&p12_bytes),
                encryption_key,
                "Failed to encrypt iOS certificate",
            )?;
            cur.p12_fingerprint = Some(hex::encode(Sha256::digest(&p12_bytes)));
            uploaded_p12_bytes = Some(p12_bytes);
            cur.p12_filename
                .get_or_insert_with(|| "ios-distribution.p12".to_string());
        }
        if let Some(p12_password) = trim_opt(cert.p12_password) {
            cur.p12_password_encrypted = encrypt_secret(
                &p12_password,
                encryption_key,
                "Failed to encrypt iOS certificate password",
            )?;
            uploaded_p12_password = Some(p12_password);
        }
    }

    if let Some(p12_bytes) = uploaded_p12_bytes {
        let metadata_password = match uploaded_p12_password {
            Some(password) => Some(password),
            None => decrypt_secret(
                cur.p12_password_encrypted.as_deref(),
                encryption_key,
                "Failed to inspect iOS certificate metadata",
            )?,
        };
        if let Some(password) = metadata_password {
            let metadata = parse_p12_metadata(p12_bytes, password).await.map_err(|e| {
                bad_request(
                    "invalid_certificate",
                    format!("Unable to inspect iOS .p12 certificate with provided password: {e}"),
                )
            })?;
            if let Some(fingerprint) = metadata.fingerprint {
                cur.p12_fingerprint = Some(fingerprint);
            }
            cur.p12_expires_at = metadata.expires_at.or(cur.p12_expires_at);
        }
    }

    if let Some(api) = req.api_credentials.clone() {
        if let Some(key_id) = trim_opt(api.key_id) {
            cur.api_key_id = Some(key_id);
        }
        if let Some(issuer_id) = trim_opt(api.issuer_id) {
            cur.api_issuer_id = Some(issuer_id);
        }
        if let Some(private_key_payload) = trim_opt(api.private_key_base64) {
            let private_key_bytes = decode_bounded_b64(
                &private_key_payload,
                MAX_API_P8_BYTES,
                "invalid_api_key",
                "Invalid base64 for App Store Connect private key",
                format!("API private key must be between 1 and {MAX_API_P8_BYTES} bytes"),
            )?;
            let private_key_pem = String::from_utf8(private_key_bytes).map_err(|_| {
                bad_request(
                    "invalid_api_key",
                    "App Store Connect private key must be UTF-8 PEM",
                )
            })?;
            cur.api_private_key_encrypted = encrypt_secret(
                &private_key_pem,
                encryption_key,
                "Failed to encrypt App Store Connect private key",
            )?;
        }
    }

    if let Some(requested) = req.shared_api_key_id.as_deref().map(str::trim) {
        if requested.is_empty() {
            cur.shared_api_key_id = None;
        } else {
            let exists = app_store_connect_keys::load_summary(pool, requested)
                .await
                .map_err(map_store_error("Failed to save iOS signing settings"))?
                .is_some();
            if !exists {
                return Err(bad_request(
                    "invalid_api_key",
                    "The selected shared App Store Connect key no longer exists",
                ));
            }
            cur.shared_api_key_id = Some(requested.to_string());
        }
    }
    let has_manual_p12 = cur.p12_encrypted.is_some()
        && cur.p12_filename.is_some()
        && cur.p12_password_encrypted.is_some();
    let has_api_credentials = cur.shared_api_key_id.is_some()
        || (cur.api_key_id.is_some()
            && cur.api_issuer_id.is_some()
            && cur.api_private_key_encrypted.is_some());

    if req.enabled {
        if bundle_ids.is_empty() {
            return Err(bad_request(
                "incomplete_signing_profile",
                "Enabled iOS signing requires at least one bundle identifier",
            ));
        }
        match req.mode {
            IosSigningMode::Manual if identity_id.is_some() => {}
            IosSigningMode::Manual if !has_manual_p12 => {
                return Err(bad_request(
                    "incomplete_signing_profile",
                    "Manual iOS signing mode requires p12 file, filename, and p12 password",
                ));
            }
            IosSigningMode::Api if !has_api_credentials => {
                return Err(bad_request(
                    "incomplete_signing_profile",
                    "API mode requires App Store Connect API credentials",
                ));
            }
            IosSigningMode::Hybrid if !has_manual_p12 => {
                return Err(bad_request(
                    "incomplete_signing_profile",
                    "Hybrid iOS signing mode requires manual p12 certificate material",
                ));
            }
            IosSigningMode::Hybrid if !has_api_credentials => {
                return Err(bad_request(
                    "incomplete_signing_profile",
                    "Hybrid mode requires App Store Connect API credentials",
                ));
            }
            _ => {}
        }
    }

    if req.provisioning_profiles.len() > MAX_PROFILE_COUNT {
        return Err(bad_request(
            "invalid_profiles",
            format!("Too many provisioning profiles (max {MAX_PROFILE_COUNT})"),
        ));
    }
    let mut profiles = Vec::with_capacity(req.provisioning_profiles.len());
    for input in req.provisioning_profiles {
        profiles.push(prepare_profile(encryption_key, export_method, input).await?);
    }

    let settings_id = if cur.id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        cur.id
    };

    let mut transaction = pool
        .begin()
        .await
        .map_err(|e| ios_signing_store_error(e, "failed to begin iOS signing transaction"))?;

    let saved = sqlx::query(
        "INSERT INTO pipeline_ios_signing_settings (
            id, pipeline_id, enabled, mode, team_id, export_method, bundle_ids_json,
            p12_filename, p12_encrypted, p12_password_encrypted, p12_fingerprint, p12_expires_at,
            api_key_id, api_issuer_id, api_private_key_encrypted, shared_api_key_id,
            created_by, updated_by, created_at, updated_at, identity_id
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?17, ?6,
            ?7, ?8, ?9, ?10, ?11,
            ?12, ?13, ?14, ?18,
            ?15, ?15, ?16, ?16, ?19
         )
         ON CONFLICT(pipeline_id) DO UPDATE SET
            enabled = excluded.enabled,
            mode = excluded.mode,
            team_id = excluded.team_id,
            export_method = excluded.export_method,
            bundle_ids_json = excluded.bundle_ids_json,
            p12_filename = excluded.p12_filename,
            p12_encrypted = excluded.p12_encrypted,
            p12_password_encrypted = excluded.p12_password_encrypted,
            p12_fingerprint = excluded.p12_fingerprint,
            p12_expires_at = excluded.p12_expires_at,
            api_key_id = excluded.api_key_id,
            api_issuer_id = excluded.api_issuer_id,
            api_private_key_encrypted = excluded.api_private_key_encrypted,
            shared_api_key_id = excluded.shared_api_key_id,
            identity_id = excluded.identity_id,
            updated_by = excluded.updated_by,
            updated_at = excluded.updated_at",
    )
    .bind(&settings_id)
    .bind(pipeline_id)
    .bind(i32::from(req.enabled))
    .bind(mode_str(req.mode))
    .bind(&team_id)
    .bind(encode_bundle_ids(&bundle_ids))
    .bind(&cur.p12_filename)
    .bind(&cur.p12_encrypted)
    .bind(&cur.p12_password_encrypted)
    .bind(&cur.p12_fingerprint)
    .bind(cur.p12_expires_at)
    .bind(&cur.api_key_id)
    .bind(&cur.api_issuer_id)
    .bind(&cur.api_private_key_encrypted)
    .bind(actor_id)
    .bind(now)
    .bind(export_method.as_str())
    .bind(&cur.shared_api_key_id)
    .bind(&identity_id)
    .execute(&mut *transaction)
    .await;
    if let Err(error) = saved {
        // The shared key was deleted after the check above.
        if is_foreign_key_violation(&error) && cur.shared_api_key_id.is_some() {
            return Err(bad_request(
                "invalid_api_key",
                "The selected shared App Store Connect key no longer exists",
            ));
        }
        return Err(ios_signing_store_error(
            error,
            "failed to save pipeline iOS signing settings",
        ));
    }

    // With a library identity the pipeline's own profiles are not used, so
    // they stay as stored.
    if identity_id.is_none()
        && previous_export_method.is_some_and(|previous| previous != export_method)
    {
        // Ad hoc and App Store profiles are not interchangeable; stale ones
        // must be replaced by an upload or an API sync before the next build.
        sqlx::query("DELETE FROM pipeline_ios_provisioning_profiles WHERE pipeline_id = ?1")
            .bind(pipeline_id)
            .execute(&mut *transaction)
            .await
            .map_err(|e| {
                ios_signing_store_error(
                    e,
                    "failed to clear iOS profiles after export method change",
                )
            })?;
    }

    for profile in profiles {
        upsert_ios_profile_row(
            &mut *transaction,
            IosProfileRowUpsert {
                pipeline_id,
                bundle_id: profile.bundle_id,
                filename: profile.filename,
                encrypted: profile.encrypted,
                profile_uuid: profile.parsed.profile_uuid,
                profile_name: profile.parsed.profile_name,
                team_id: profile.parsed.team_id,
                expires_at: profile.parsed.expires_at,
                checksum: profile.checksum,
                actor_id,
                now: now_unix(),
            },
            "Failed to save provisioning profile",
        )
        .await?;
    }

    if req.enabled && identity_id.is_none() && matches!(req.mode, IosSigningMode::Manual) {
        let profile_rows = load_ios_profiles(&mut *transaction, pipeline_id)
            .await
            .map_err(|e| {
                ios_signing_store_error(
                    e,
                    "failed to load iOS provisioning profiles for validation",
                )
            })?;
        let available_bundles: HashSet<String> = profile_rows
            .into_iter()
            .filter(|row| row.profile_encrypted.is_some())
            .map(|row| row.bundle_id)
            .collect();
        for bundle_id in &bundle_ids {
            if !available_bundles.contains(bundle_id) {
                return Err(bad_request(
                    "incomplete_signing_profile",
                    format!(
                        "Manual iOS signing mode requires provisioning profile for bundle '{bundle_id}'"
                    ),
                ));
            }
        }
    }

    if identity_id.is_none() {
        prune_ios_profiles(&mut *transaction, pipeline_id, &bundle_ids)
            .await
            .map_err(|e| {
                ios_signing_store_error(e, "failed to prune removed iOS provisioning profiles")
            })?;
    }

    transaction
        .commit()
        .await
        .map_err(|e| ios_signing_store_error(e, "failed to commit iOS signing settings"))?;

    Ok(SavedIosSigning {
        enabled: req.enabled,
        mode: req.mode,
        export_method,
        bundle_ids,
        shared_api_key_id: cur.shared_api_key_id,
    })
}

/// An uploaded provisioning profile, checked and encrypted, ready to store.
struct PreparedProfile {
    bundle_id: String,
    filename: Option<String>,
    encrypted: Option<String>,
    parsed: ParsedProvisioningProfile,
    checksum: String,
}

async fn prepare_profile(
    encryption_key: &[u8],
    export_method: IosExportMethod,
    input: IosProvisioningProfileInput,
) -> Result<PreparedProfile, ApiFailure> {
    let bundle_id = input.bundle_id.trim().to_string();
    if !is_valid_bundle_id(&bundle_id) {
        return Err(bad_request(
            "invalid_profiles",
            format!("Invalid bundle identifier '{bundle_id}'"),
        ));
    }
    let Some(profile_payload) = trim_opt(input.profile_base64) else {
        return Err(bad_request(
            "invalid_profiles",
            format!("Provisioning profile payload is required for bundle '{bundle_id}'"),
        ));
    };

    let profile_bytes = decode_bounded_b64(
        &profile_payload,
        MAX_PROFILE_BYTES,
        "invalid_profiles",
        format!("Invalid base64 provisioning profile for bundle '{bundle_id}'"),
        format!(
            "Provisioning profile for bundle '{bundle_id}' must be between 1 and {MAX_PROFILE_BYTES} bytes"
        ),
    )?;

    let parsed = parse_provisioning_profile(profile_bytes.clone())
        .await
        .map_err(|e| {
            bad_request(
                "invalid_profiles",
                format!("Invalid provisioning profile for bundle '{bundle_id}': {e}"),
            )
        })?;
    if parsed.bundle_id != bundle_id && parsed.bundle_id != "*" {
        return Err(bad_request(
            "invalid_profiles",
            format!(
                "Provisioning profile bundle mismatch for '{bundle_id}'; profile contains '{}'",
                parsed.bundle_id
            ),
        ));
    }
    if !parsed.distribution.matches(export_method) {
        return Err(bad_request(
            "invalid_profiles",
            format!(
                "Provisioning profile for '{bundle_id}' is a {} profile; this pipeline exports with {} profile",
                parsed.distribution.label(),
                expected_profile_label(export_method)
            ),
        ));
    }

    let encrypted = encrypt_secret(
        &encode_b64(&profile_bytes),
        encryption_key,
        "Failed to encrypt provisioning profile",
    )?;
    let checksum = hex::encode(Sha256::digest(&profile_bytes));
    let filename = trim_opt(input.profile_filename)
        .map(|filename| validate_materialized_filename(filename, "profile_filename"))
        .transpose()?
        .unwrap_or_else(|| generate_profile_filename(&bundle_id, parsed.profile_uuid.as_deref()));

    Ok(PreparedProfile {
        bundle_id,
        filename: Some(filename),
        encrypted,
        parsed,
        checksum,
    })
}

pub async fn list_pipeline_ios_devices(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(pipeline_id): Path<String>,
) -> ApiResult<ListPipelineIosDevicesResponse> {
    require_pipeline_manage(&state.db, &auth, &pipeline_id, "Failed to load iOS devices").await?;
    let devices = load_ios_devices(&state.db, &pipeline_id)
        .await
        .map_err(map_store_error("Failed to load iOS devices"))?;
    Ok(Json(ListPipelineIosDevicesResponse {
        pipeline_id,
        devices: devices.into_iter().map(device_row_to_contract).collect(),
    }))
}

pub async fn register_pipeline_ios_device(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(pipeline_id): Path<String>,
    Json(req): Json<RegisterIosDeviceRequest>,
) -> ApiResult<RegisterIosDeviceResponse> {
    let udid = req.udid.trim().to_uppercase();
    let name = req.name.trim().to_string();
    let platform = req.platform.unwrap_or_else(|| "IOS".to_string());

    if !validate_udid(&udid) {
        return Err(bad_request(
            "invalid_input",
            "udid must be alphanumeric and 1-64 characters",
        ));
    }
    if name.is_empty() || name.len() > MAX_DEVICE_NAME_LEN {
        return Err(bad_request(
            "invalid_input",
            format!("name must be between 1 and {MAX_DEVICE_NAME_LEN} characters"),
        ));
    }

    require_pipeline_manage(
        &state.db,
        &auth,
        &pipeline_id,
        "Failed to register iOS device",
    )
    .await?;

    register_device_for_pipeline(
        &state,
        &pipeline_id,
        &udid,
        &name,
        &platform,
        &auth.0.user_id,
        &auth.0.email,
    )
    .await
    .map(Json)
}

/// Whether the pipeline can register devices with Apple: iOS signing with
/// an App Store Connect key.
pub(crate) async fn can_register_devices(state: &AppState, pipeline_id: &str) -> bool {
    match load_ios_settings(&state.db, pipeline_id).await {
        Ok(Some(settings)) => matches!(
            load_api_credentials(&state.db, &settings, &state.encryption_key).await,
            Ok(Some(_))
        ),
        _ => false,
    }
}

/// Register a device with Apple for a pipeline's signing and refresh its
/// profiles, for the settings page and for a phone registering itself from
/// the install page.
pub(crate) async fn register_device_for_pipeline(
    state: &AppState,
    pipeline_id: &str,
    udid: &str,
    name: &str,
    platform: &str,
    actor_user_id: &str,
    actor_email: &str,
) -> Result<RegisterIosDeviceResponse, ApiFailure> {
    let pool = state.db.clone();
    let pipeline_id = pipeline_id.to_string();
    let udid = udid.to_string();
    let (settings, creds) = load_pipeline_api_context(
        &pool,
        &state.encryption_key,
        &pipeline_id,
        "Failed to register iOS device",
        "App Store Connect API credentials are required to register devices",
    )
    .await?;

    let client = reqwest::Client::new();
    let remote = apple_api::register_device(&client, &creds, &udid, name, platform).await?;

    let now = now_unix();
    let existing = sqlx::query_as::<_, IosDeviceRow>(
        "SELECT id, device_id, udid, name, platform, status, added_at, last_synced_at
         FROM pipeline_ios_signing_devices WHERE pipeline_id = ?1 AND udid = ?2",
    )
    .bind(&pipeline_id)
    .bind(&udid)
    .fetch_optional(&pool)
    .await
    .map_err(map_store_error("Failed to register iOS device"))?;

    let row_id = existing
        .as_ref()
        .map(|r| r.id.clone())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    upsert_ios_device_row(
        &pool,
        &row_id,
        &pipeline_id,
        &udid,
        &remote,
        now,
        actor_user_id,
    )
    .await
    .map_err(map_store_error("Failed to register iOS device"))?;

    audit_pipeline_event(
        &pool,
        actor_user_id,
        "pipeline_ios_device_registered",
        &pipeline_id,
        serde_json::json!({
            "pipeline_id": &pipeline_id,
            "udid": &udid,
            "device_name": &remote.name,
            "platform": &remote.platform,
            "actor": actor_email,
        }),
    )
    .await;

    let mut profile_sync_triggered = false;
    if matches!(
        parse_mode(&settings.mode),
        IosSigningMode::Api | IosSigningMode::Hybrid
    ) {
        match sync_ios_signing_assets(
            &pool,
            &state.encryption_key,
            &pipeline_id,
            &settings,
            actor_user_id,
            &creds,
        )
        .await
        {
            Ok((updated_profiles, sync_warnings)) => {
                profile_sync_triggered = true;
                audit_pipeline_event(
                    &pool,
                    actor_user_id,
                    "pipeline_ios_signing_sync",
                    &pipeline_id,
                    serde_json::json!({
                        "pipeline_id": &pipeline_id,
                        "actor": actor_email,
                        "trigger": "device_register",
                        "updated_profiles": updated_profiles,
                        "warnings_count": sync_warnings.len(),
                    }),
                )
                .await;
            }
            Err((status, err)) => {
                warn!(
                    pipeline_id = %pipeline_id,
                    actor = %actor_email,
                    code = %err.code,
                    error = %err.error,
                    http_status = %status,
                    "iOS profile sync after device registration failed"
                );
            }
        }
    }

    Ok(RegisterIosDeviceResponse {
        pipeline_id,
        device: RegisteredIosDevice {
            id: row_id,
            device_id: Some(remote.device_id),
            udid,
            name: remote.name,
            platform: remote.platform,
            status: remote.status,
            added_at: existing.map(|r| r.added_at).unwrap_or(now),
            last_synced_at: Some(now),
        },
        profile_sync_triggered,
    })
}

pub async fn sync_pipeline_ios_signing(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(pipeline_id): Path<String>,
) -> ApiResult<SyncPipelineIosSigningResponse> {
    require_pipeline_manage(
        &state.db,
        &auth,
        &pipeline_id,
        "Failed to sync iOS signing settings",
    )
    .await?;
    let (settings, creds) = load_pipeline_api_context(
        &state.db,
        &state.encryption_key,
        &pipeline_id,
        "Failed to sync iOS signing settings",
        "App Store Connect API credentials are required to sync iOS signing",
    )
    .await?;

    let bundle_ids = parse_bundle_ids(&settings.bundle_ids_json);
    let (updated_profiles, warnings) = sync_ios_signing_assets(
        &state.db,
        &state.encryption_key,
        &pipeline_id,
        &settings,
        &auth.0.user_id,
        &creds,
    )
    .await?;

    audit_pipeline_event(
        &state.db,
        &auth.0.user_id,
        "pipeline_ios_signing_sync",
        &pipeline_id,
        serde_json::json!({
            "pipeline_id": &pipeline_id,
            "actor": &auth.0.email,
            "bundle_ids": &bundle_ids,
            "updated_profiles": updated_profiles,
        }),
    )
    .await;

    Ok(Json(SyncPipelineIosSigningResponse {
        pipeline_id,
        ok: true,
        updated_profiles,
        synced_bundle_ids: bundle_ids,
        warnings,
    }))
}

pub async fn get_job_ios_signing(
    State(state): State<Arc<AppState>>,
    Path((runner_id, job_id)): Path<(String, String)>,
    runner_auth: RunnerAuth,
    headers: HeaderMap,
) -> ApiResult<RunnerIosSigningResponse> {
    if runner_auth.runner_id != runner_id {
        return Err(forbidden(
            "runner_mismatch",
            "Runner token does not match the requested runner ID",
        ));
    }

    let pipeline_id =
        require_active_job_signing_grant(&state.db, &job_id, &runner_id, &headers).await?;
    job_ios_signing(&state.db, &state.encryption_key, &pipeline_id, &job_id)
        .await
        .map(Json)
}

/// The iOS signing a build of `pipeline_id` gets: its workflow's identity,
/// else the identity the pipeline picks, else the pipeline's own files.
pub(crate) async fn job_ios_signing(
    pool: &SqlitePool,
    encryption_key: &[u8],
    pipeline_id: &str,
    job_id: &str,
) -> Result<RunnerIosSigningResponse, ApiFailure> {
    // A workflow that names an identity signs with it instead of the
    // pipeline's settings.
    if let Some(bundle) =
        crate::signing_identities::job_ios_bundle(pool, encryption_key, job_id).await?
    {
        return Ok(RunnerIosSigningResponse {
            bundle: Some(bundle),
        });
    }

    let Some(settings) = load_ios_settings(pool, pipeline_id)
        .await
        .map_err(map_store_error("Failed to load iOS signing settings"))?
    else {
        return Ok(RunnerIosSigningResponse { bundle: None });
    };
    if settings.enabled == 0 {
        return Ok(RunnerIosSigningResponse { bundle: None });
    }
    if let (IosSigningMode::Manual, Some(identity_id)) =
        (parse_mode(&settings.mode), settings.identity_id.as_deref())
    {
        let bundle =
            crate::signing_identities::pipeline_ios_bundle(pool, encryption_key, identity_id)
                .await?;
        return Ok(RunnerIosSigningResponse {
            bundle: Some(bundle),
        });
    }

    let missing = |msg: &str| internal_err("incomplete_signing_profile", msg);
    let team_id = settings
        .team_id
        .clone()
        .ok_or_else(|| missing("iOS signing is enabled but team_id is missing"))?;
    let p12_filename = settings.p12_filename.clone().ok_or_else(|| {
        missing("iOS signing is enabled but p12 filename is missing (run iOS signing sync)")
    })?;
    let p12_base64 = decrypt_secret(
        settings.p12_encrypted.as_deref(),
        encryption_key,
        "Failed to load iOS certificate",
    )?
    .ok_or_else(|| {
        missing("iOS signing is enabled but p12 payload is missing (run iOS signing sync)")
    })?;
    let p12_password = decrypt_secret(
        settings.p12_password_encrypted.as_deref(),
        encryption_key,
        "Failed to load iOS certificate password",
    )?
    .ok_or_else(|| {
        missing("iOS signing is enabled but p12 password is missing (run iOS signing sync)")
    })?;

    let p12_bytes = decode_b64(&p12_base64).map_err(log_internal_err(
        "incomplete_signing_profile",
        "Stored iOS signing certificate payload is invalid; run iOS signing sync",
    ))?;
    parse_p12_metadata(p12_bytes, p12_password.clone())
        .await
        .map_err(log_internal_err("incomplete_signing_profile", "Stored iOS signing certificate password does not match certificate payload; run iOS signing sync"))?;

    let active_bundle_ids: HashSet<String> = parse_bundle_ids(&settings.bundle_ids_json)
        .into_iter()
        .collect();
    let now = now_unix();
    let profile_rows: Vec<_> = load_ios_profiles(pool, pipeline_id)
        .await
        .map_err(map_store_error("Failed to load iOS provisioning profiles"))?
        .into_iter()
        .filter(|row| {
            active_bundle_ids.contains(&row.bundle_id)
                && row.expires_at.is_none_or(|expires_at| expires_at > now)
        })
        .collect();
    if profile_rows.is_empty() {
        return Err(missing(
            "iOS signing is enabled but no provisioning profiles are configured",
        ));
    }

    let mut provisioning_profiles = Vec::with_capacity(profile_rows.len());
    for row in profile_rows {
        let profile_filename = row.profile_filename.unwrap_or_else(|| {
            generate_profile_filename(&row.bundle_id, row.profile_uuid.as_deref())
        });
        let profile_base64 = decrypt_secret(
            row.profile_encrypted.as_deref(),
            encryption_key,
            "Failed to load iOS provisioning profile",
        )?
        .ok_or_else(|| {
            internal_err(
                "incomplete_signing_profile",
                format!(
                    "iOS provisioning profile payload is missing for bundle '{}'",
                    row.bundle_id
                ),
            )
        })?;
        provisioning_profiles.push(RunnerIosProvisioningProfile {
            bundle_id: row.bundle_id,
            profile_filename,
            profile_base64,
            profile_uuid: row.profile_uuid,
            profile_name: row.profile_name,
        });
    }

    Ok(RunnerIosSigningResponse {
        bundle: Some(RunnerIosSigningBundle {
            enabled: true,
            mode: parse_mode(&settings.mode),
            team_id,
            export_method: IosExportMethod::from_stored(&settings.export_method),
            p12_filename,
            p12_base64,
            p12_password,
            provisioning_profiles,
        }),
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::http::StatusCode;

    use super::*;
    use crate::app_store_connect_keys::tests::{insert_shared_key, insert_signing, signing_pool};

    const KEY: [u8; 32] = [7u8; 32];

    /// A self-signed certificate and key as a .p12, like one Apple issues.
    fn test_p12(serial: &str) -> (Vec<u8>, String) {
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("key.pem");
        let cert = dir.path().join("cert.pem");
        let p12 = dir.path().join("cert.p12");
        let run = |args: &[&str]| {
            let output = Command::new("openssl").args(args).output().unwrap();
            assert!(output.status.success(), "{output:?}");
        };
        run(&[
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "30",
            "-subj",
            "/CN=iPhone Distribution: Test",
            "-set_serial",
            &format!("0x{serial}"),
            "-keyout",
            key.to_str().unwrap(),
            "-out",
            cert.to_str().unwrap(),
        ]);
        run(&[
            "pkcs12",
            "-export",
            "-inkey",
            key.to_str().unwrap(),
            "-in",
            cert.to_str().unwrap(),
            "-out",
            p12.to_str().unwrap(),
            "-passout",
            "pass:secret",
        ]);
        (fs::read(p12).unwrap(), "secret".to_string())
    }

    #[test]
    fn no_command_in_this_module_takes_a_password_flag() {
        let source = include_str!("pipeline_ios_signing.rs");
        let production = &source[..source.find("#[cfg(test)]\nmod tests").unwrap()];
        for flag in ['p', 'P'] {
            let literal = format!("\"-{flag}\"");
            assert!(
                !production.contains(&literal),
                "{literal} would put a password on a process command line"
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn keychain_import_check_accepts_the_right_password_only() {
        let (p12, password) = test_p12("5a");
        let (p12, password) = reexport_p12_legacy(p12, password).await.unwrap();
        verify_p12_keychain_import_compatibility(p12.clone(), password)
            .await
            .unwrap();
        verify_p12_keychain_import_compatibility(p12, "wrong".to_string())
            .await
            .unwrap_err();
    }

    /// An Apple team that issues the same certificate each time and counts how
    /// often it is asked to.
    struct FakeTeam {
        certificate: GeneratedApiCertificateBundle,
        issued: StdMutex<Vec<apple_api::AppleCertificateRecord>>,
        created: AtomicUsize,
    }

    impl FakeTeam {
        async fn new(serial: &str) -> Self {
            let (p12, password) = test_p12(serial);
            let metadata = parse_p12_metadata(p12.clone(), password.clone())
                .await
                .unwrap();
            Self {
                certificate: GeneratedApiCertificateBundle {
                    certificate_id: format!("cert-{serial}"),
                    p12_base64: base64::engine::general_purpose::STANDARD.encode(p12),
                    p12_password: password,
                    metadata,
                },
                issued: StdMutex::new(Vec::new()),
                created: AtomicUsize::new(0),
            }
        }
    }

    impl TeamCertificateAuthority for FakeTeam {
        async fn list(&self) -> Result<Vec<apple_api::AppleCertificateRecord>, ApiFailure> {
            Ok(self.issued.lock().unwrap().clone())
        }

        async fn create(&self) -> Result<GeneratedApiCertificateBundle, ApiFailure> {
            self.created.fetch_add(1, Ordering::SeqCst);
            self.issued
                .lock()
                .unwrap()
                .push(apple_api::AppleCertificateRecord {
                    certificate_id: self.certificate.certificate_id.clone(),
                    certificate_content: None,
                    certificate_type: Some("DISTRIBUTION".to_string()),
                    serial_number: self.certificate.metadata.serial_number.clone(),
                    expiration_date: None,
                });
            Ok(self.certificate.clone())
        }
    }

    async fn settings(pool: &SqlitePool, pipeline_id: &str) -> IosSigningSettingsRow {
        load_ios_settings(pool, pipeline_id).await.unwrap().unwrap()
    }

    async fn obtain(
        pool: &SqlitePool,
        pipeline_id: &str,
        issuer_id: &str,
        team: &FakeTeam,
    ) -> GeneratedApiCertificateBundle {
        let settings = settings(pool, pipeline_id).await;
        obtain_team_certificate(
            pool,
            &KEY,
            &settings,
            "u1",
            issuer_id,
            team,
            &mut Vec::new(),
        )
        .await
        .unwrap()
    }

    async fn ios_pool() -> SqlitePool {
        let pool = signing_pool().await;
        sqlx::raw_sql("INSERT INTO users VALUES ('u1'); INSERT INTO pipelines VALUES ('pl3');")
            .execute(&pool)
            .await
            .unwrap();
        insert_shared_key(&pool, &KEY, "team").await;
        pool
    }

    #[tokio::test]
    async fn pipelines_sharing_a_key_share_one_distribution_certificate() {
        let pool = ios_pool().await;
        insert_signing(&pool, &KEY, "pl1", Some("team")).await;
        insert_signing(&pool, &KEY, "pl2", Some("team")).await;
        let team = FakeTeam::new("A1B2C3").await;

        let (first, second) = tokio::join!(
            obtain(&pool, "pl1", "shared-issuer", &team),
            obtain(&pool, "pl2", "shared-issuer", &team),
        );

        assert_eq!(team.created.load(Ordering::SeqCst), 1);
        assert_eq!(first.certificate_id, second.certificate_id);
        for pipeline_id in ["pl1", "pl2"] {
            let stored = settings(&pool, pipeline_id).await;
            assert_eq!(
                stored.p12_filename.as_deref(),
                Some("ios-distribution-api.p12")
            );
            let p12 = crypto::decrypt(stored.p12_encrypted.as_deref().unwrap(), &KEY).unwrap();
            assert_eq!(p12, team.certificate.p12_base64);
        }
    }

    #[tokio::test]
    async fn a_certificate_is_not_reused_across_teams_or_once_apple_drops_it() {
        let pool = ios_pool().await;
        insert_signing(&pool, &KEY, "pl1", Some("team")).await;
        insert_signing(&pool, &KEY, "pl2", None).await;
        insert_signing(&pool, &KEY, "pl3", Some("team")).await;
        let team = FakeTeam::new("D4E5F6").await;

        obtain(&pool, "pl1", "shared-issuer", &team).await;
        // pl2 signs with its own key for another team.
        obtain(&pool, "pl2", "own-issuer", &team).await;
        assert_eq!(team.created.load(Ordering::SeqCst), 2);

        // A certificate revoked in Apple's portal is not handed out again.
        team.issued.lock().unwrap().clear();
        obtain(&pool, "pl3", "shared-issuer", &team).await;
        assert_eq!(team.created.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn a_new_certificate_is_stored_before_profiles_are_generated() {
        let pool = ios_pool().await;
        insert_signing(&pool, &KEY, "pl1", Some("team")).await;
        let team = FakeTeam::new("0A0B0C").await;

        // Profile generation runs after this returns, so whatever it does the
        // certificate's private key is already on the pipeline.
        obtain(&pool, "pl1", "shared-issuer", &team).await;
        let stored = settings(&pool, "pl1").await;
        assert!(stored.p12_encrypted.is_some() && stored.p12_password_encrypted.is_some());
        assert_eq!(
            stored.p12_fingerprint,
            team.certificate.metadata.fingerprint
        );
    }

    async fn snapshot(pool: &SqlitePool, pipeline_id: &str) -> String {
        format!(
            "{:?} {:?}",
            load_ios_settings(pool, pipeline_id).await.unwrap(),
            load_ios_profiles(pool, pipeline_id).await.unwrap()
        )
    }

    fn update(value: serde_json::Value) -> UpdatePipelineIosSigningRequest {
        serde_json::from_value(value).unwrap()
    }

    #[tokio::test]
    async fn a_rejected_update_leaves_signing_settings_and_profiles_unchanged() {
        let pool = ios_pool().await;
        insert_signing(&pool, &KEY, "pl1", None).await;
        sqlx::query(
            "UPDATE pipeline_ios_signing_settings
             SET bundle_ids_json = '[\"com.example.app\"]', team_id = 'ABCDE12345',
                 p12_filename = 'dist.p12', p12_encrypted = 'p12', p12_password_encrypted = 'pw'",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO pipeline_ios_provisioning_profiles
                (id, pipeline_id, bundle_id, profile_encrypted, created_at, updated_at)
             VALUES ('prof1', 'pl1', 'com.example.app', 'profile', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let before = snapshot(&pool, "pl1").await;

        let base = serde_json::json!({
            "enabled": true,
            "mode": "api",
            "export_method": "ad_hoc",
            "team_id": "ABCDE12345",
            "bundle_ids": ["com.example.app"],
        });
        let with = |extra: serde_json::Value| {
            let mut value = base.clone();
            value
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            update(value)
        };
        let profile = serde_json::json!({ "bundle_id": "com.example.app", "profile_base64": "!" });
        let rejected = [
            // An invalid profile alongside an export method change.
            with(serde_json::json!({ "provisioning_profiles": [profile] })),
            with(
                serde_json::json!({ "provisioning_profiles": vec![profile; MAX_PROFILE_COUNT + 1] }),
            ),
            // Manual mode with the export method changed has no profile left,
            // which is only found after the stored profiles are cleared.
            with(serde_json::json!({ "mode": "manual" })),
        ];
        for req in rejected {
            let (status, _) = save_ios_signing(&pool, &KEY, "pl1", "u1", req)
                .await
                .err()
                .unwrap();
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(snapshot(&pool, "pl1").await, before);
        }

        // The same change without the bad profile is saved.
        save_ios_signing(&pool, &KEY, "pl1", "u1", with(serde_json::json!({})))
            .await
            .unwrap();
        let saved = settings(&pool, "pl1").await;
        assert_eq!(saved.export_method, "ad_hoc");
        assert!(load_ios_profiles(&pool, "pl1").await.unwrap().is_empty());
    }

    #[test]
    fn profile_distribution_is_read_from_profile_plist() {
        let app_store = serde_json::json!({ "Entitlements": { "get-task-allow": false } });
        let ad_hoc = serde_json::json!({
            "ProvisionedDevices": ["00008110-000A"],
            "Entitlements": { "get-task-allow": false }
        });
        let development = serde_json::json!({
            "ProvisionedDevices": ["00008110-000A"],
            "Entitlements": { "get-task-allow": true }
        });
        let enterprise = serde_json::json!({ "ProvisionsAllDevices": true });

        assert_eq!(
            ProfileDistribution::from_profile_json(&app_store),
            ProfileDistribution::AppStore
        );
        assert_eq!(
            ProfileDistribution::from_profile_json(&ad_hoc),
            ProfileDistribution::AdHoc
        );
        assert_eq!(
            ProfileDistribution::from_profile_json(&development),
            ProfileDistribution::Development
        );
        assert_eq!(
            ProfileDistribution::from_profile_json(&enterprise),
            ProfileDistribution::Enterprise
        );
    }

    #[test]
    fn only_matching_profiles_are_accepted_for_an_export_method() {
        assert!(ProfileDistribution::AdHoc.matches(IosExportMethod::AdHoc));
        assert!(!ProfileDistribution::AdHoc.matches(IosExportMethod::AppStore));
        assert!(ProfileDistribution::AppStore.matches(IosExportMethod::AppStore));
        assert!(!ProfileDistribution::AppStore.matches(IosExportMethod::AdHoc));
        assert!(!ProfileDistribution::Development.matches(IosExportMethod::AdHoc));
    }

    #[test]
    fn generated_profile_names_differ_by_export_method() {
        let ad_hoc = profile_name_for_bundle("com.example.app", IosExportMethod::AdHoc);
        let app_store = profile_name_for_bundle("com.example.app", IosExportMethod::AppStore);
        assert!(ad_hoc.starts_with("oore-adhoc-"));
        assert!(app_store.starts_with("oore-appstore-"));
    }
}
