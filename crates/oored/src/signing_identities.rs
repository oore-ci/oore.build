//! The project credential library: named signing identities that v2 files
//! and per-workflow pipeline settings pick by name, so each workflow signs
//! with its own keys instead of the pipeline's.
//!
//! Resolution happens when a build is created and is recorded in its
//! snapshot (`signing_identities`, `publish_disabled`), so the runner's
//! signing and publish lookups need no file read and keep their shape.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use base64::Engine;
use oore_contract::pipeline_config::{EnvironmentPublishSpec, PlannedPublish};
use oore_contract::{
    AndroidKeystoreInput, AndroidSigningBuildType, ApiError, CreateSigningIdentityRequest,
    IosDistributionInput, IosExportMethod, IosSigningMode, ListPipelineWorkflowSettingsResponse,
    ListSigningIdentitiesResponse, OkResponse, PipelineWorkflowSettings,
    RunnerAndroidSigningProfile, RunnerIosProvisioningProfile, RunnerIosSigningBundle,
    SigningIdentity, SigningIdentityKind, SigningIdentityPipelineUse, SigningIdentityProfile,
    SigningIdentityResponse, SigningIdentityUse, SigningSpec,
    UpdatePipelineWorkflowSettingsRequest, UpdateSigningIdentityRequest, is_valid_workflow_name,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};
use tracing::error;
use uuid::Uuid;
use zeroize::Zeroize;

use crate::AppState;
use crate::crypto;
use crate::extractors::AuthUser;
use crate::project_rbac::{
    ProjectPermission, require_pipeline_project_permission, require_project_permission,
    resolve_effective_project_role,
};
use crate::util::{api_err, now_unix};

type ApiFailure = (StatusCode, Json<ApiError>);
type ApiResult<T> = Result<Json<T>, ApiFailure>;

const MAX_NAME_LEN: usize = 64;
const MAX_KEYSTORE_BYTES: usize = 1024 * 1024;
const MAX_P12_BYTES: usize = 256 * 1024;
const MAX_PROFILE_BYTES: usize = 256 * 1024;
const MAX_PROFILES: usize = 32;

use crate::util::store_error;

fn invalid(message: impl Into<String>) -> ApiFailure {
    api_err(StatusCode::BAD_REQUEST, "invalid_input", message)
}

pub(crate) fn kind_str(kind: SigningIdentityKind) -> &'static str {
    match kind {
        SigningIdentityKind::AndroidKeystore => "android_keystore",
        SigningIdentityKind::IosDistribution => "ios_distribution",
    }
}

fn parse_kind(raw: &str) -> SigningIdentityKind {
    match raw {
        "ios_distribution" => SigningIdentityKind::IosDistribution,
        _ => SigningIdentityKind::AndroidKeystore,
    }
}

/// Names follow workflow names, so a file can say `signing: { ios: coin-store }`.
fn normalize_name(name: &str) -> Result<String, ApiFailure> {
    let name = name.trim();
    if !is_valid_workflow_name(name) || name.len() > MAX_NAME_LEN {
        return Err(invalid(
            "name must start with a letter or digit and use only letters, digits, '-' and '_' (max 64 chars)",
        ));
    }
    Ok(name.to_string())
}

fn decode(value: &str, field: &str, max: usize) -> Result<Vec<u8>, ApiFailure> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value.trim())
        .map_err(|_| invalid(format!("{field} must be base64")))?;
    if bytes.is_empty() {
        return Err(invalid(format!("{field} must not be empty")));
    }
    if bytes.len() > max {
        return Err(invalid(format!("{field} is larger than {max} bytes")));
    }
    Ok(bytes)
}

fn required(value: &str, field: &str) -> Result<String, ApiFailure> {
    let value = value.trim();
    if value.is_empty() {
        return Err(invalid(format!("{field} is required")));
    }
    Ok(value.to_string())
}

// ── Stored shapes ───────────────────────────────────────────────

/// Encrypted as a whole into `material_encrypted`.
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Material {
    AndroidKeystore {
        keystore_filename: String,
        keystore_base64: String,
        store_password: String,
        key_alias: String,
        key_password: String,
    },
    IosDistribution {
        team_id: String,
        export_method: IosExportMethod,
        p12_filename: String,
        p12_base64: String,
        p12_password: String,
        profiles: Vec<RunnerIosProvisioningProfile>,
    },
}

impl Drop for Material {
    fn drop(&mut self) {
        match self {
            Material::AndroidKeystore {
                keystore_base64,
                store_password,
                key_password,
                ..
            } => {
                keystore_base64.zeroize();
                store_password.zeroize();
                key_password.zeroize();
            }
            Material::IosDistribution {
                p12_base64,
                p12_password,
                profiles,
                ..
            } => {
                p12_base64.zeroize();
                p12_password.zeroize();
                for profile in profiles {
                    profile.profile_base64.zeroize();
                }
            }
        }
    }
}

/// What the API shows, stored in `summary`.
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Summary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub export_method: Option<IosExportMethod>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub profiles: Vec<SigningIdentityProfile>,
}

fn base64_bytes(value: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode(value.trim())
        .unwrap_or_else(|_| value.trim().as_bytes().to_vec())
}

/// A hash of the key material, keyed with the instance key so it says
/// nothing about the passwords it covers. Identical uploads hash the same,
/// whatever their file names, so the library keeps one identity for them.
pub(crate) fn content_hash(material: &Material, encryption_key: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"oore-signing-identity-v1\0");
    hasher.update(encryption_key);
    let mut field = |bytes: &[u8]| {
        hasher.update((bytes.len() as u64).to_be_bytes());
        hasher.update(bytes);
    };
    match material {
        Material::AndroidKeystore {
            keystore_base64,
            store_password,
            key_alias,
            key_password,
            ..
        } => {
            field(b"android_keystore");
            field(&base64_bytes(keystore_base64));
            field(store_password.as_bytes());
            field(key_alias.as_bytes());
            field(key_password.as_bytes());
        }
        Material::IosDistribution {
            export_method,
            p12_base64,
            p12_password,
            profiles,
            ..
        } => {
            field(b"ios_distribution");
            field(export_method.as_str().as_bytes());
            field(&base64_bytes(p12_base64));
            field(p12_password.as_bytes());
            let mut sorted: Vec<_> = profiles.iter().collect();
            sorted.sort_by(|a, b| a.bundle_id.cmp(&b.bundle_id));
            for profile in sorted {
                field(profile.bundle_id.as_bytes());
                field(&base64_bytes(&profile.profile_base64));
            }
        }
    }
    hex::encode(hasher.finalize())
}

fn android_material(input: &AndroidKeystoreInput) -> Result<(Material, Summary), ApiFailure> {
    decode(
        &input.keystore_base64,
        "android.keystore_base64",
        MAX_KEYSTORE_BYTES,
    )?;
    let material = Material::AndroidKeystore {
        keystore_filename: required(&input.keystore_filename, "android.keystore_filename")?,
        keystore_base64: input.keystore_base64.trim().to_string(),
        store_password: required(&input.store_password, "android.store_password")?,
        key_alias: required(&input.key_alias, "android.key_alias")?,
        key_password: required(&input.key_password, "android.key_password")?,
    };
    let Material::AndroidKeystore {
        keystore_filename,
        key_alias,
        ..
    } = &material
    else {
        unreachable!("built as android");
    };
    let summary = Summary {
        filename: Some(keystore_filename.clone()),
        key_alias: Some(key_alias.clone()),
        ..Summary::default()
    };
    Ok((material, summary))
}

async fn ios_material(input: &IosDistributionInput) -> Result<(Material, Summary), ApiFailure> {
    let p12 = decode(&input.p12_base64, "ios.p12_base64", MAX_P12_BYTES)?;
    let p12_filename = required(&input.p12_filename, "ios.p12_filename")?;
    if input.profiles.is_empty() {
        return Err(invalid(
            "ios.profiles needs at least one provisioning profile",
        ));
    }
    if input.profiles.len() > MAX_PROFILES {
        return Err(invalid(format!(
            "ios.profiles holds at most {MAX_PROFILES} profiles"
        )));
    }
    let expires_at = crate::pipeline_ios_signing::inspect_p12(p12, input.p12_password.clone())
        .await
        .map_err(|e| {
            invalid(format!(
                "The certificate could not be opened with that password: {e:#}"
            ))
        })?;

    let mut team_id: Option<String> = None;
    let mut export_method: Option<IosExportMethod> = None;
    let mut profiles = Vec::new();
    let mut summaries = Vec::new();
    for (index, profile) in input.profiles.iter().enumerate() {
        let field = format!("ios.profiles[{index}]");
        let bytes = decode(
            &profile.profile_base64,
            &format!("{field}.profile_base64"),
            MAX_PROFILE_BYTES,
        )?;
        let inspected = crate::pipeline_ios_signing::inspect_provisioning_profile(bytes)
            .await
            .map_err(|e| invalid(format!("{field} is not a provisioning profile: {e:#}")))?;
        let Some(method) = inspected.export_method else {
            return Err(invalid(format!(
                "{field} is a {} profile; use an ad hoc or App Store distribution profile",
                inspected.distribution
            )));
        };
        if export_method.is_some_and(|existing| existing != method) {
            return Err(invalid(
                "ios.profiles mixes ad hoc and App Store profiles; one identity exports one way",
            ));
        }
        export_method = Some(method);
        if let Some(profile_team) = &inspected.team_id {
            if team_id.as_ref().is_some_and(|team| team != profile_team) {
                return Err(invalid("ios.profiles belong to different Apple teams"));
            }
            team_id = Some(profile_team.clone());
        }
        if summaries
            .iter()
            .any(|existing: &SigningIdentityProfile| existing.bundle_id == inspected.bundle_id)
        {
            return Err(invalid(format!(
                "ios.profiles has two profiles for {}",
                inspected.bundle_id
            )));
        }
        profiles.push(RunnerIosProvisioningProfile {
            bundle_id: inspected.bundle_id.clone(),
            profile_filename: required(
                &profile.profile_filename,
                &format!("{field}.profile_filename"),
            )?,
            profile_base64: profile.profile_base64.trim().to_string(),
            profile_uuid: inspected.profile_uuid.clone(),
            profile_name: inspected.profile_name.clone(),
        });
        summaries.push(SigningIdentityProfile {
            bundle_id: inspected.bundle_id,
            profile_name: inspected.profile_name,
            profile_uuid: inspected.profile_uuid,
            expires_at: inspected.expires_at,
        });
    }
    let team_id = team_id.ok_or_else(|| invalid("ios.profiles do not name an Apple team"))?;
    let export_method = export_method.expect("at least one profile");
    let summary = Summary {
        filename: Some(p12_filename.clone()),
        team_id: Some(team_id.clone()),
        export_method: Some(export_method),
        expires_at,
        profiles: summaries,
        ..Summary::default()
    };
    Ok((
        Material::IosDistribution {
            team_id,
            export_method,
            p12_filename,
            p12_base64: input.p12_base64.trim().to_string(),
            p12_password: input.p12_password.clone(),
            profiles,
        },
        summary,
    ))
}

async fn material_for(
    kind: SigningIdentityKind,
    android: Option<&AndroidKeystoreInput>,
    ios: Option<&IosDistributionInput>,
) -> Result<(Material, Summary), ApiFailure> {
    match (kind, android, ios) {
        (SigningIdentityKind::AndroidKeystore, Some(input), None) => android_material(input),
        (SigningIdentityKind::IosDistribution, None, Some(input)) => ios_material(input).await,
        (SigningIdentityKind::AndroidKeystore, _, _) => Err(invalid(
            "an android_keystore identity takes `android` and no `ios`",
        )),
        (SigningIdentityKind::IosDistribution, _, _) => Err(invalid(
            "an ios_distribution identity takes `ios` and no `android`",
        )),
    }
}

// ── Reading ─────────────────────────────────────────────────────

async fn uses_of(
    pool: &SqlitePool,
    identity_id: &str,
) -> Result<Vec<SigningIdentityUse>, ApiFailure> {
    let rows = sqlx::query(
        "SELECT s.pipeline_id, p.name AS pipeline_name, s.workflow \
         FROM pipeline_workflow_settings s JOIN pipelines p ON p.id = s.pipeline_id \
         WHERE s.android_identity_id = ?1 OR s.ios_identity_id = ?1 \
         ORDER BY p.name, s.workflow",
    )
    .bind(identity_id)
    .fetch_all(pool)
    .await
    .map_err(|e| store_error("Failed to load where the identity is used", e))?;
    Ok(rows
        .iter()
        .map(|row| SigningIdentityUse {
            pipeline_id: row.get("pipeline_id"),
            pipeline_name: row.get("pipeline_name"),
            workflow: row.get("workflow"),
        })
        .collect())
}

async fn pipeline_uses_of(
    pool: &SqlitePool,
    identity_id: &str,
) -> Result<Vec<SigningIdentityPipelineUse>, ApiFailure> {
    let rows = sqlx::query(
        "SELECT s.pipeline_id, p.name AS pipeline_name, s.build_type \
         FROM pipeline_android_signing_profiles s JOIN pipelines p ON p.id = s.pipeline_id \
         WHERE s.identity_id = ?1 \
         UNION ALL \
         SELECT s.pipeline_id, p.name, NULL \
         FROM pipeline_ios_signing_settings s JOIN pipelines p ON p.id = s.pipeline_id \
         WHERE s.identity_id = ?1 \
         ORDER BY 2, 3",
    )
    .bind(identity_id)
    .fetch_all(pool)
    .await
    .map_err(|e| store_error("Failed to load where the identity is used", e))?;
    Ok(rows
        .iter()
        .map(|row| SigningIdentityPipelineUse {
            pipeline_id: row.get("pipeline_id"),
            pipeline_name: row.get("pipeline_name"),
            build_type: row
                .get::<Option<String>, _>("build_type")
                .map(|raw| match raw.as_str() {
                    "debug" => AndroidSigningBuildType::Debug,
                    _ => AndroidSigningBuildType::Release,
                }),
        })
        .collect())
}

async fn row_to_identity(
    pool: &SqlitePool,
    row: &sqlx::sqlite::SqliteRow,
) -> Result<SigningIdentity, ApiFailure> {
    let summary: Summary =
        serde_json::from_str(&row.get::<String, _>("summary")).unwrap_or_default();
    let id: String = row.get("id");
    Ok(SigningIdentity {
        used_by: uses_of(pool, &id).await?,
        used_by_pipelines: pipeline_uses_of(pool, &id).await?,
        id,
        project_id: row.get("project_id"),
        name: row.get("name"),
        kind: parse_kind(&row.get::<String, _>("kind")),
        filename: summary.filename,
        key_alias: summary.key_alias,
        team_id: summary.team_id,
        export_method: summary.export_method,
        expires_at: summary.expires_at,
        profiles: summary.profiles,
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    })
}

async fn load_identity_row(
    pool: &SqlitePool,
    project_id: &str,
    identity_id: &str,
) -> Result<sqlx::sqlite::SqliteRow, ApiFailure> {
    sqlx::query("SELECT * FROM project_signing_identities WHERE id = ?1 AND project_id = ?2")
        .bind(identity_id)
        .bind(project_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| store_error("Failed to load the signing identity", e))?
        .ok_or_else(|| {
            api_err(
                StatusCode::NOT_FOUND,
                "not_found",
                "Signing identity not found",
            )
        })
}

async fn require_project(
    state: &AppState,
    auth: &AuthUser,
    project_id: &str,
    permission: ProjectPermission,
) -> Result<(), ApiFailure> {
    let effective = resolve_effective_project_role(
        &state.db,
        &auth.0.user_id,
        &auth.0.role,
        project_id,
        &auth.0.auth_source,
    )
    .await?;
    require_project_permission(&effective, permission)
}

fn name_taken(e: &sqlx::Error, name: &str) -> Option<ApiFailure> {
    e.as_database_error()
        .filter(|db| db.is_unique_violation())
        .map(|_| {
            api_err(
                StatusCode::CONFLICT,
                "name_taken",
                format!("This project already has a signing identity named {name}"),
            )
        })
}

// ── Handlers ────────────────────────────────────────────────────

/// `GET /v1/projects/{project_id}/signing-identities`
pub async fn list_signing_identities(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(project_id): Path<String>,
) -> ApiResult<ListSigningIdentitiesResponse> {
    require_project(&state, &auth, &project_id, ProjectPermission::Read).await?;
    let rows = sqlx::query(
        "SELECT * FROM project_signing_identities WHERE project_id = ?1 ORDER BY kind, name",
    )
    .bind(&project_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| store_error("Failed to list signing identities", e))?;
    let mut identities = Vec::with_capacity(rows.len());
    for row in &rows {
        identities.push(row_to_identity(&state.db, row).await?);
    }
    Ok(Json(ListSigningIdentitiesResponse { identities }))
}

/// `POST /v1/projects/{project_id}/signing-identities`
pub async fn create_signing_identity(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(project_id): Path<String>,
    Json(req): Json<CreateSigningIdentityRequest>,
) -> Result<(StatusCode, Json<SigningIdentityResponse>), ApiFailure> {
    require_project(
        &state,
        &auth,
        &project_id,
        ProjectPermission::ManagePipelines,
    )
    .await?;
    let name = normalize_name(&req.name)?;
    let (material, summary) =
        material_for(req.kind, req.android.as_ref(), req.ios.as_ref()).await?;
    let hash = content_hash(&material, &state.encryption_key);
    let encrypted = crypto::encrypt(
        &serde_json::to_string(&material).expect("material serializes"),
        &state.encryption_key,
    )
    .map_err(|e| store_error("Failed to encrypt the signing identity", e))?;
    let id = Uuid::new_v4().to_string();
    let now = now_unix();
    sqlx::query(
        "INSERT INTO project_signing_identities \
         (id, project_id, name, kind, summary, material_encrypted, created_by, updated_by, created_at, updated_at, content_hash) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?8, ?9)",
    )
    .bind(&id)
    .bind(&project_id)
    .bind(&name)
    .bind(kind_str(req.kind))
    .bind(serde_json::to_string(&summary).expect("summary serializes"))
    .bind(&encrypted)
    .bind(&auth.0.user_id)
    .bind(now)
    .bind(&hash)
    .execute(&state.db)
    .await
    .map_err(|e| name_taken(&e, &name).unwrap_or_else(|| store_error("Failed to save the signing identity", e)))?;
    let row = load_identity_row(&state.db, &project_id, &id).await?;
    Ok((
        StatusCode::CREATED,
        Json(SigningIdentityResponse {
            identity: row_to_identity(&state.db, &row).await?,
        }),
    ))
}

/// `PATCH /v1/projects/{project_id}/signing-identities/{identity_id}`
pub async fn update_signing_identity(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path((project_id, identity_id)): Path<(String, String)>,
    Json(req): Json<UpdateSigningIdentityRequest>,
) -> ApiResult<SigningIdentityResponse> {
    require_project(
        &state,
        &auth,
        &project_id,
        ProjectPermission::ManagePipelines,
    )
    .await?;
    let row = load_identity_row(&state.db, &project_id, &identity_id).await?;
    let kind = parse_kind(&row.get::<String, _>("kind"));
    let name = match &req.name {
        Some(name) => normalize_name(name)?,
        None => row.get("name"),
    };
    let replaced = if req.android.is_some() || req.ios.is_some() {
        let (material, summary) =
            material_for(kind, req.android.as_ref(), req.ios.as_ref()).await?;
        Some((
            crypto::encrypt(
                &serde_json::to_string(&material).expect("material serializes"),
                &state.encryption_key,
            )
            .map_err(|e| store_error("Failed to encrypt the signing identity", e))?,
            serde_json::to_string(&summary).expect("summary serializes"),
            Some(content_hash(&material, &state.encryption_key)),
        ))
    } else {
        None
    };
    let (encrypted, summary, hash) = replaced.unwrap_or_else(|| {
        (
            row.get("material_encrypted"),
            row.get::<String, _>("summary"),
            row.get::<Option<String>, _>("content_hash"),
        )
    });
    sqlx::query(
        "UPDATE project_signing_identities \
         SET name = ?1, summary = ?2, material_encrypted = ?3, updated_by = ?4, updated_at = ?5, \
             content_hash = ?7 \
         WHERE id = ?6",
    )
    .bind(&name)
    .bind(&summary)
    .bind(&encrypted)
    .bind(&auth.0.user_id)
    .bind(now_unix())
    .bind(&identity_id)
    .bind(&hash)
    .execute(&state.db)
    .await
    .map_err(|e| {
        name_taken(&e, &name)
            .unwrap_or_else(|| store_error("Failed to save the signing identity", e))
    })?;
    // Pipelines that sign iOS with it follow its team, export and bundles.
    sync_ios_pipelines(&state.db, &identity_id)
        .await
        .map_err(|e| store_error("Failed to update the pipelines that use the identity", e))?;
    let row = load_identity_row(&state.db, &project_id, &identity_id).await?;
    Ok(Json(SigningIdentityResponse {
        identity: row_to_identity(&state.db, &row).await?,
    }))
}

/// `DELETE /v1/projects/{project_id}/signing-identities/{identity_id}`.
/// Refused while a pipeline's workflow settings pick it.
pub async fn delete_signing_identity(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path((project_id, identity_id)): Path<(String, String)>,
) -> ApiResult<OkResponse> {
    require_project(
        &state,
        &auth,
        &project_id,
        ProjectPermission::ManagePipelines,
    )
    .await?;
    load_identity_row(&state.db, &project_id, &identity_id).await?;
    let pipeline_uses = pipeline_uses_of(&state.db, &identity_id).await?;
    if !pipeline_uses.is_empty() {
        let mut names: Vec<&str> = pipeline_uses
            .iter()
            .map(|usage| usage.pipeline_name.as_str())
            .collect();
        names.dedup();
        return Err(api_err(
            StatusCode::CONFLICT,
            "identity_in_use",
            format!(
                "Pipelines sign with this identity: {}. Pick another in their signing settings first.",
                names.join(", ")
            ),
        ));
    }
    let uses = uses_of(&state.db, &identity_id).await?;
    if !uses.is_empty() {
        let list = uses
            .iter()
            .map(|usage| format!("{} ({})", usage.pipeline_name, usage.workflow))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(api_err(
            StatusCode::CONFLICT,
            "identity_in_use",
            format!("Workflow settings use this identity: {list}. Pick another there first."),
        ));
    }
    sqlx::query("DELETE FROM project_signing_identities WHERE id = ?1")
        .bind(&identity_id)
        .execute(&state.db)
        .await
        .map_err(|e| store_error("Failed to delete the signing identity", e))?;
    Ok(Json(OkResponse { ok: true }))
}

// ── Per-workflow pipeline settings ──────────────────────────────

fn settings_from_row(row: &sqlx::sqlite::SqliteRow) -> PipelineWorkflowSettings {
    PipelineWorkflowSettings {
        workflow: row.get("workflow"),
        android_identity_id: row.get("android_identity_id"),
        ios_identity_id: row.get("ios_identity_id"),
        publish_enabled: row.get::<Option<i64>, _>("publish_enabled").map(|v| v != 0),
        approval_required: row
            .get::<Option<i64>, _>("approval_required")
            .map(|v| v != 0),
        testflight_groups: row
            .try_get::<Option<String>, _>("testflight_groups")
            .ok()
            .flatten()
            .and_then(|json| serde_json::from_str(&json).ok()),
        updated_at: Some(row.get("updated_at")),
    }
}

pub(crate) async fn load_workflow_settings(
    pool: &SqlitePool,
    pipeline_id: &str,
    workflow: &str,
) -> Result<Option<PipelineWorkflowSettings>, sqlx::Error> {
    Ok(sqlx::query(
        "SELECT * FROM pipeline_workflow_settings WHERE pipeline_id = ?1 AND workflow = ?2",
    )
    .bind(pipeline_id)
    .bind(workflow)
    .fetch_optional(pool)
    .await?
    .as_ref()
    .map(settings_from_row))
}

/// `GET /v1/pipelines/{pipeline_id}/workflow-settings`
pub async fn list_pipeline_workflow_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(pipeline_id): Path<String>,
) -> ApiResult<ListPipelineWorkflowSettingsResponse> {
    require_pipeline_project_permission(
        &state.db,
        &auth.0.user_id,
        &auth.0.role,
        &auth.0.auth_source,
        &pipeline_id,
        ProjectPermission::Read,
    )
    .await?;
    let rows = sqlx::query(
        "SELECT * FROM pipeline_workflow_settings WHERE pipeline_id = ?1 ORDER BY workflow",
    )
    .bind(&pipeline_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| store_error("Failed to load workflow settings", e))?;
    Ok(Json(ListPipelineWorkflowSettingsResponse {
        pipeline_id,
        settings: rows.iter().map(settings_from_row).collect(),
    }))
}

async fn check_identity(
    pool: &SqlitePool,
    project_id: &str,
    identity_id: Option<&str>,
    kind: SigningIdentityKind,
    field: &str,
) -> Result<(), ApiFailure> {
    let Some(identity_id) = identity_id else {
        return Ok(());
    };
    let stored: Option<String> = sqlx::query_scalar(
        "SELECT kind FROM project_signing_identities WHERE id = ?1 AND project_id = ?2",
    )
    .bind(identity_id)
    .bind(project_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| store_error("Failed to load the signing identity", e))?;
    match stored {
        None => Err(invalid(format!(
            "{field} is not a signing identity of this project"
        ))),
        Some(stored) if parse_kind(&stored) != kind => Err(invalid(format!(
            "{field} must be an {} identity",
            kind_str(kind)
        ))),
        Some(_) => Ok(()),
    }
}

/// TestFlight group names as stored: trimmed, without blanks or repeats.
/// An empty list is the same as none.
fn clean_testflight_groups(groups: Option<&[String]>) -> Result<Option<Vec<String>>, ApiFailure> {
    let Some(groups) = groups else {
        return Ok(None);
    };
    let mut cleaned: Vec<String> = Vec::new();
    for group in groups {
        let group = group.trim();
        if group.is_empty() || cleaned.iter().any(|seen| seen == group) {
            continue;
        }
        if group.chars().count() > 100 || group.contains(", ") {
            return Err(invalid(format!(
                "TestFlight group '{group}' must be at most 100 characters and contain no \", \""
            )));
        }
        cleaned.push(group.to_string());
    }
    if cleaned.len() > 20 {
        return Err(invalid("at most 20 TestFlight groups are allowed"));
    }
    Ok(Some(cleaned).filter(|groups| !groups.is_empty()))
}

/// `PUT /v1/pipelines/{pipeline_id}/workflow-settings/{workflow}`
pub async fn update_pipeline_workflow_settings(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path((pipeline_id, workflow)): Path<(String, String)>,
    Json(req): Json<UpdatePipelineWorkflowSettingsRequest>,
) -> ApiResult<PipelineWorkflowSettings> {
    let project_id = require_pipeline_project_permission(
        &state.db,
        &auth.0.user_id,
        &auth.0.role,
        &auth.0.auth_source,
        &pipeline_id,
        ProjectPermission::ManagePipelines,
    )
    .await?;
    if !is_valid_workflow_name(&workflow) {
        return Err(invalid("workflow is not a valid workflow name"));
    }
    let existing = load_workflow_settings(&state.db, &pipeline_id, &workflow)
        .await
        .map_err(|e| store_error("Failed to load workflow settings", e))?;
    // Changing a gate takes the same role as changing the pipeline's policy.
    if existing.as_ref().and_then(|s| s.approval_required) != req.approval_required {
        require_project(&state, &auth, &project_id, ProjectPermission::ApproveBuild).await?;
    }
    check_identity(
        &state.db,
        &project_id,
        req.android_identity_id.as_deref(),
        SigningIdentityKind::AndroidKeystore,
        "android_identity_id",
    )
    .await?;
    check_identity(
        &state.db,
        &project_id,
        req.ios_identity_id.as_deref(),
        SigningIdentityKind::IosDistribution,
        "ios_identity_id",
    )
    .await?;

    let testflight_groups = clean_testflight_groups(req.testflight_groups.as_deref())?;
    let empty = req.android_identity_id.is_none()
        && req.ios_identity_id.is_none()
        && req.publish_enabled.is_none()
        && req.approval_required.is_none()
        && testflight_groups.is_none();
    if empty {
        sqlx::query(
            "DELETE FROM pipeline_workflow_settings WHERE pipeline_id = ?1 AND workflow = ?2",
        )
        .bind(&pipeline_id)
        .bind(&workflow)
        .execute(&state.db)
        .await
        .map_err(|e| store_error("Failed to save workflow settings", e))?;
        return Ok(Json(PipelineWorkflowSettings {
            workflow,
            ..PipelineWorkflowSettings::default()
        }));
    }
    sqlx::query(
        "INSERT INTO pipeline_workflow_settings \
         (pipeline_id, workflow, android_identity_id, ios_identity_id, publish_enabled, approval_required, updated_by, updated_at, testflight_groups) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
         ON CONFLICT(pipeline_id, workflow) DO UPDATE SET \
           android_identity_id = excluded.android_identity_id, \
           ios_identity_id = excluded.ios_identity_id, \
           publish_enabled = excluded.publish_enabled, \
           approval_required = excluded.approval_required, \
           testflight_groups = excluded.testflight_groups, \
           updated_by = excluded.updated_by, \
           updated_at = excluded.updated_at",
    )
    .bind(&pipeline_id)
    .bind(&workflow)
    .bind(&req.android_identity_id)
    .bind(&req.ios_identity_id)
    .bind(req.publish_enabled.map(i64::from))
    .bind(req.approval_required.map(i64::from))
    .bind(&auth.0.user_id)
    .bind(now_unix())
    .bind(
        testflight_groups
            .as_ref()
            .map(|groups| serde_json::to_string(groups).unwrap_or_default()),
    )
    .execute(&state.db)
    .await
    .map_err(|e| store_error("Failed to save workflow settings", e))?;
    let saved = load_workflow_settings(&state.db, &pipeline_id, &workflow)
        .await
        .map_err(|e| store_error("Failed to load workflow settings", e))?
        .expect("just saved");
    Ok(Json(saved))
}

// ── Build binding ───────────────────────────────────────────────

/// What a build of one workflow signs and publishes with, recorded in its
/// snapshot when it is created.
#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct WorkflowBinding {
    pub android_identity_id: Option<String>,
    pub ios_identity_id: Option<String>,
    pub publish_disabled: bool,
    /// Replaces the pipeline's approval policy.
    pub approval_required: Option<bool>,
    /// Replaces the TestFlight groups of an upload to TestFlight.
    pub testflight_groups: Option<Vec<String>>,
    /// The file names an App Store Connect upload for this workflow, so the
    /// upload runs even when the pipeline's App Store settings are off.
    pub app_store_upload: bool,
    /// Environments the file's `publish.environment` names, by platform
    /// (`android` or `ios`) to environment id.
    pub publish_environments: Vec<(String, String)>,
    /// An environment the build publishes to requires approval, so the
    /// build waits for one of the environment's approvers.
    pub environment_approval: bool,
    /// The App Review settings of a file's `publish.app_store` with
    /// destination app_store, which the release monitor follows.
    pub app_store_review: Option<AppStoreReview>,
}

/// The App Review fields a file's `publish.app_store` sets for destination
/// app_store. Fields left out keep the pipeline's App Store settings.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct AppStoreReview {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub submit_for_review: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phased_release: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_type: Option<oore_contract::AppStoreReleaseType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earliest_release_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel_previous_submission: Option<bool>,
}

impl AppStoreReview {
    pub fn from_spec(spec: &oore_contract::pipeline_config::AppStorePublishSpec) -> Option<Self> {
        (spec.destination == oore_contract::AppStoreDestination::AppStore).then(|| Self {
            submit_for_review: spec.submit_for_review,
            phased_release: spec.phased_release,
            release_type: spec.release_type,
            earliest_release_date: spec.earliest_release_date.clone(),
            cancel_previous_submission: spec.cancel_previous_submission,
        })
    }

    /// Apply to a release's settings, as the runner applied them to its upload.
    pub fn apply(&self, config: &mut oore_contract::AppStorePublishConfig) {
        config.destination = oore_contract::AppStoreDestination::AppStore;
        if let Some(submit) = self.submit_for_review {
            config.submit_for_review = submit;
        }
        if let Some(phased) = self.phased_release {
            config.phased_release = phased;
        }
        if let Some(release_type) = self.release_type {
            config.release_type = release_type;
        }
        if let Some(date) = &self.earliest_release_date {
            config.earliest_release_date = Some(date.clone());
        }
        if let Some(cancel) = self.cancel_previous_submission {
            config.cancel_previous_submission = cancel;
        }
    }
}

impl WorkflowBinding {
    pub fn write_to(&self, snapshot: &mut serde_json::Value) {
        let mut identities = serde_json::Map::new();
        if let Some(id) = &self.android_identity_id {
            identities.insert("android".into(), serde_json::json!(id));
        }
        if let Some(id) = &self.ios_identity_id {
            identities.insert("ios".into(), serde_json::json!(id));
        }
        if !identities.is_empty() {
            snapshot["signing_identities"] = serde_json::Value::Object(identities);
        }
        if self.publish_disabled {
            snapshot["publish_disabled"] = serde_json::json!(true);
        }
        if let Some(groups) = &self.testflight_groups {
            snapshot["testflight_groups"] = serde_json::json!(groups);
        }
        if self.app_store_upload {
            snapshot["app_store_upload"] = serde_json::json!(true);
        }
        if !self.publish_environments.is_empty() {
            snapshot["publish_environments"] = serde_json::Value::Object(
                self.publish_environments
                    .iter()
                    .map(|(platform, id)| (platform.clone(), serde_json::json!(id)))
                    .collect(),
            );
        }
        if self.environment_approval {
            snapshot["environment_approval"] = serde_json::json!(true);
        }
        if let Some(review) = &self.app_store_review {
            snapshot["app_store_review"] = serde_json::json!(review);
        }
    }
}

struct NamedIdentity {
    id: String,
    kind: SigningIdentityKind,
    export_method: Option<IosExportMethod>,
}

async fn identity_by(
    pool: &SqlitePool,
    project_id: &str,
    column: &str,
    value: &str,
) -> Result<Option<NamedIdentity>, sqlx::Error> {
    let sql = match column {
        "id" => {
            "SELECT id, kind, summary FROM project_signing_identities WHERE project_id = ?1 AND id = ?2"
        }
        _ => {
            "SELECT id, kind, summary FROM project_signing_identities WHERE project_id = ?1 AND name = ?2"
        }
    };
    Ok(sqlx::query(sql)
        .bind(project_id)
        .bind(value)
        .fetch_optional(pool)
        .await?
        .map(|row| {
            let summary: Summary =
                serde_json::from_str(&row.get::<String, _>("summary")).unwrap_or_default();
            NamedIdentity {
                id: row.get("id"),
                kind: parse_kind(&row.get::<String, _>("kind")),
                export_method: summary.export_method,
            }
        }))
}

/// Resolve the identities a build of `workflow` signs with: the pipeline's
/// workflow settings first, then the names the file gives in `signing`.
/// `Err` is a message for the user: a name the library does not hold, an
/// identity of the wrong kind, or an ad hoc identity for an App Store upload.
pub(crate) async fn resolve_workflow_binding(
    pool: &SqlitePool,
    project_id: &str,
    pipeline_id: &str,
    workflow: Option<&str>,
    file_signing: &SigningSpec,
    needs_app_store_export: bool,
    environments: &[PlannedPublish<EnvironmentPublishSpec>],
) -> Result<WorkflowBinding, String> {
    let settings = match workflow {
        Some(workflow) => load_workflow_settings(pool, pipeline_id, workflow)
            .await
            .map_err(|e| {
                error!(error = %e, "failed to load workflow settings");
                "Failed to load the workflow settings".to_string()
            })?,
        None => None,
    }
    .unwrap_or_default();
    let scope = workflow
        .map(|name| format!("workflow {name}"))
        .unwrap_or_else(|| "this build".to_string());

    let mut binding = WorkflowBinding {
        publish_disabled: settings.publish_enabled == Some(false),
        approval_required: settings.approval_required,
        testflight_groups: settings.testflight_groups.clone(),
        ..WorkflowBinding::default()
    };
    binding.app_store_upload = needs_app_store_export && !binding.publish_disabled;
    // A key that fails the file's own checks fails the publish step instead.
    for planned in environments
        .iter()
        .filter(|planned| planned.error.is_none())
    {
        let key = &planned.spec.environment;
        let platform = oore_contract::pipeline_config::platform_key(&planned.spec.platform);
        let row: Option<(String, String, i64)> = sqlx::query_as(
            "SELECT id, store, approval_required FROM project_environments \
             WHERE project_id = ?1 AND env_key = ?2",
        )
        .bind(project_id)
        .bind(key)
        .fetch_optional(pool)
        .await
        .map_err(|e| {
            error!(error = %e, "failed to load an environment");
            "Failed to load the app's environments".to_string()
        })?;
        let Some((id, store, approval_required)) = row else {
            return Err(format!(
                "{scope} publishes {platform} to the environment '{key}', which this app does not have; add it as a track with `oore api create_project_environment`, or fix {}",
                planned.source
            ));
        };
        let expected = match planned.spec.platform {
            oore_contract::BuildPlatform::Ios => "app_store",
            _ => "google_play",
        };
        if store != expected {
            return Err(format!(
                "{scope} publishes {platform} to the environment '{key}', which releases to {}; pick an environment on {} for {}",
                store_label(&store),
                store_label(expected),
                planned.source
            ));
        }
        if binding.publish_disabled {
            continue;
        }
        if approval_required != 0 {
            binding.environment_approval = true;
            // The environment's rule holds whatever the workflow settings say.
            binding.approval_required = Some(true);
        }
        binding
            .publish_environments
            .push((platform.to_string(), id));
    }
    for (platform, kind, picked, named) in [
        (
            "android",
            SigningIdentityKind::AndroidKeystore,
            settings.android_identity_id.as_deref(),
            file_signing.android.as_deref(),
        ),
        (
            "ios",
            SigningIdentityKind::IosDistribution,
            settings.ios_identity_id.as_deref(),
            file_signing.ios.as_deref(),
        ),
    ] {
        let lookup = match (picked, named) {
            (Some(id), _) => identity_by(pool, project_id, "id", id).await,
            (None, Some(name)) => identity_by(pool, project_id, "name", name.trim()).await,
            (None, None) => continue,
        }
        .map_err(|e| {
            error!(error = %e, "failed to load a signing identity");
            "Failed to load the signing identities".to_string()
        })?;
        let Some(identity) = lookup else {
            return Err(match named {
                Some(name) if picked.is_none() => format!(
                    "{scope} signs {platform} with '{name}', which is not in the project's signing identities; add it under Project settings > Signing, or fix signing.{platform}"
                ),
                _ => format!(
                    "{scope}'s {platform} signing identity was deleted; pick another in the pipeline's workflow settings"
                ),
            });
        };
        if identity.kind != kind {
            return Err(format!(
                "{scope} signs {platform} with '{}', which is an {} identity",
                named.unwrap_or("the picked identity"),
                kind_str(identity.kind)
            ));
        }
        if kind == SigningIdentityKind::IosDistribution
            && needs_app_store_export
            && !binding.publish_disabled
            && identity.export_method == Some(IosExportMethod::AdHoc)
        {
            return Err(format!(
                "{scope} uploads to App Store Connect, but its iOS signing identity holds ad hoc profiles; use an identity with App Store profiles"
            ));
        }
        match platform {
            "android" => binding.android_identity_id = Some(identity.id),
            _ => binding.ios_identity_id = Some(identity.id),
        }
    }
    Ok(binding)
}

// ── Runner side ─────────────────────────────────────────────────

async fn snapshot_identity(
    pool: &SqlitePool,
    encryption_key: &[u8],
    job_id: &str,
    platform: &str,
) -> Result<Option<Material>, ApiFailure> {
    let snapshot: Option<String> =
        sqlx::query_scalar("SELECT config_snapshot FROM builds WHERE id = ?1")
            .bind(job_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| store_error("Failed to load build signing settings", e))?;
    let snapshot = snapshot.and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
    if let Some(message) = snapshot
        .as_ref()
        .and_then(|snapshot| snapshot.get("signing_error"))
        .and_then(serde_json::Value::as_str)
    {
        return Err(api_err(StatusCode::CONFLICT, "invalid_signing", message));
    }
    let Some(identity_id) = snapshot.and_then(|snapshot| {
        snapshot
            .get("signing_identities")
            .and_then(|ids| ids.get(platform))
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
    }) else {
        return Ok(None);
    };
    let encrypted: Option<String> = sqlx::query_scalar(
        "SELECT i.material_encrypted FROM project_signing_identities i \
         JOIN builds b ON b.project_id = i.project_id \
         WHERE i.id = ?1 AND b.id = ?2",
    )
    .bind(&identity_id)
    .bind(job_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| store_error("Failed to load build signing settings", e))?;
    let Some(encrypted) = encrypted else {
        return Err(api_err(
            StatusCode::CONFLICT,
            "signing_identity_missing",
            format!("The {platform} signing identity this build was created with was deleted"),
        ));
    };
    decrypt_material(&encrypted, encryption_key).map(Some)
}

fn decrypt_material(encrypted: &str, encryption_key: &[u8]) -> Result<Material, ApiFailure> {
    let mut plain = crypto::decrypt(encrypted, encryption_key).map_err(|e| {
        error!(error = %e, "failed to decrypt a signing identity");
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "decryption_error",
            "Failed to load build signing settings",
        )
    })?;
    let material = serde_json::from_str::<Material>(&plain)
        .map_err(|e| store_error("Failed to load build signing settings", e));
    plain.zeroize();
    material
}

/// The decrypted material of a library identity, for a pipeline's own
/// signing. `None` when the identity is gone.
async fn identity_material(
    pool: &SqlitePool,
    encryption_key: &[u8],
    identity_id: &str,
) -> Result<Option<Material>, ApiFailure> {
    let encrypted: Option<String> = sqlx::query_scalar(
        "SELECT material_encrypted FROM project_signing_identities WHERE id = ?1",
    )
    .bind(identity_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| store_error("Failed to load build signing settings", e))?;
    encrypted
        .map(|encrypted| decrypt_material(&encrypted, encryption_key))
        .transpose()
}

fn android_profile(
    material: Option<Material>,
    build_type: AndroidSigningBuildType,
) -> Option<RunnerAndroidSigningProfile> {
    match material? {
        Material::AndroidKeystore {
            ref keystore_filename,
            ref keystore_base64,
            ref store_password,
            ref key_alias,
            ref key_password,
        } => Some(RunnerAndroidSigningProfile {
            build_type,
            enabled: true,
            keystore_filename: keystore_filename.clone(),
            keystore_base64: keystore_base64.clone(),
            store_password: store_password.clone(),
            key_alias: key_alias.clone(),
            key_password: key_password.clone(),
        }),
        _ => None,
    }
}

fn ios_bundle(material: Option<Material>) -> Option<RunnerIosSigningBundle> {
    match material? {
        Material::IosDistribution {
            ref team_id,
            export_method,
            ref p12_filename,
            ref p12_base64,
            ref p12_password,
            ref profiles,
        } => Some(RunnerIosSigningBundle {
            enabled: true,
            mode: IosSigningMode::Manual,
            team_id: team_id.clone(),
            export_method,
            p12_filename: p12_filename.clone(),
            p12_base64: p12_base64.clone(),
            p12_password: p12_password.clone(),
            provisioning_profiles: profiles.clone(),
        }),
        _ => None,
    }
}

/// The release profile a build's Android signing identity holds, when its
/// workflow names one.
pub(crate) async fn job_android_release_profile(
    pool: &SqlitePool,
    encryption_key: &[u8],
    job_id: &str,
) -> Result<Option<RunnerAndroidSigningProfile>, ApiFailure> {
    Ok(android_profile(
        snapshot_identity(pool, encryption_key, job_id, "android").await?,
        AndroidSigningBuildType::Release,
    ))
}

/// The signing bundle a build's iOS signing identity holds, when its
/// workflow names one.
pub(crate) async fn job_ios_bundle(
    pool: &SqlitePool,
    encryption_key: &[u8],
    job_id: &str,
) -> Result<Option<RunnerIosSigningBundle>, ApiFailure> {
    Ok(ios_bundle(
        snapshot_identity(pool, encryption_key, job_id, "ios").await?,
    ))
}

/// The keystore of the identity a pipeline's Android build type picks.
/// A deleted identity is an error, so the build fails instead of shipping
/// unsigned.
pub(crate) async fn pipeline_android_profile(
    pool: &SqlitePool,
    encryption_key: &[u8],
    identity_id: &str,
    build_type: AndroidSigningBuildType,
) -> Result<RunnerAndroidSigningProfile, ApiFailure> {
    android_profile(
        identity_material(pool, encryption_key, identity_id).await?,
        build_type,
    )
    .ok_or_else(missing_pipeline_identity)
}

/// The certificate and profiles of the identity a pipeline's iOS signing
/// picks.
pub(crate) async fn pipeline_ios_bundle(
    pool: &SqlitePool,
    encryption_key: &[u8],
    identity_id: &str,
) -> Result<RunnerIosSigningBundle, ApiFailure> {
    ios_bundle(identity_material(pool, encryption_key, identity_id).await?)
        .ok_or_else(missing_pipeline_identity)
}

fn missing_pipeline_identity() -> ApiFailure {
    api_err(
        StatusCode::CONFLICT,
        "signing_identity_missing",
        "The pipeline's signing identity is missing from the app's signing library; pick another in the pipeline's signing settings",
    )
}

/// What a pipeline copies from the identity it picks.
pub(crate) struct PickedIdentity {
    pub id: String,
    pub team_id: Option<String>,
    pub export_method: Option<IosExportMethod>,
    pub bundle_ids: Vec<String>,
}

/// Check that `identity_id` is a `kind` identity of the pipeline's app.
pub(crate) async fn pick_for_pipeline(
    pool: &SqlitePool,
    pipeline_id: &str,
    identity_id: &str,
    kind: SigningIdentityKind,
) -> Result<PickedIdentity, ApiFailure> {
    let row = sqlx::query(
        "SELECT i.id, i.kind, i.summary FROM project_signing_identities i \
         JOIN pipelines p ON p.project_id = i.project_id \
         WHERE p.id = ?1 AND i.id = ?2",
    )
    .bind(pipeline_id)
    .bind(identity_id.trim())
    .fetch_optional(pool)
    .await
    .map_err(|e| store_error("Failed to load the signing identity", e))?
    .ok_or_else(|| invalid("The signing identity is not in this app's signing library"))?;
    if parse_kind(&row.get::<String, _>("kind")) != kind {
        return Err(invalid(format!("Pick an {} identity here", kind_str(kind))));
    }
    let summary: Summary =
        serde_json::from_str(&row.get::<String, _>("summary")).unwrap_or_default();
    Ok(PickedIdentity {
        id: row.get("id"),
        team_id: summary.team_id,
        export_method: summary.export_method,
        bundle_ids: summary
            .profiles
            .into_iter()
            .map(|profile| profile.bundle_id)
            .collect(),
    })
}

/// The name of a library identity, for the pipeline signing responses.
pub(crate) async fn identity_name(
    pool: &SqlitePool,
    identity_id: Option<&str>,
) -> sqlx::Result<Option<String>> {
    let Some(identity_id) = identity_id else {
        return Ok(None);
    };
    sqlx::query_scalar("SELECT name FROM project_signing_identities WHERE id = ?1")
        .bind(identity_id)
        .fetch_optional(pool)
        .await
}

/// Copy an iOS identity's team, export method and bundle IDs onto the
/// pipelines that sign with it, which publishing and store checks read.
pub(crate) async fn sync_ios_pipelines(
    executor: impl sqlx::SqliteExecutor<'_>,
    identity_id: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE pipeline_ios_signing_settings SET \
           team_id = COALESCE((SELECT json_extract(summary, '$.team_id') \
                               FROM project_signing_identities WHERE id = ?1), team_id), \
           export_method = COALESCE((SELECT json_extract(summary, '$.export_method') \
                                     FROM project_signing_identities WHERE id = ?1), export_method), \
           bundle_ids_json = COALESCE((SELECT json_group_array(json_extract(p.value, '$.bundle_id')) \
                                       FROM project_signing_identities i, json_each(i.summary, '$.profiles') p \
                                       WHERE i.id = ?1), bundle_ids_json) \
         WHERE identity_id = ?1",
    )
    .bind(identity_id)
    .execute(executor)
    .await?;
    Ok(())
}

/// Whether a build's workflow settings turn its publishing off.
pub(crate) async fn job_publish_disabled(
    pool: &SqlitePool,
    job_id: &str,
) -> Result<bool, ApiFailure> {
    let disabled: Option<i64> = sqlx::query_scalar(
        "SELECT COALESCE(json_extract(config_snapshot, '$.publish_disabled'), 0) FROM builds WHERE id = ?1",
    )
    .bind(job_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| store_error("Failed to load publish settings", e))?;
    Ok(disabled.unwrap_or(0) != 0)
}

fn store_label(store: &str) -> &'static str {
    match store {
        "app_store" => "the App Store",
        _ => "Google Play",
    }
}

/// The environment a build's `publish.environment` names for `platform`
/// (`android` or `ios`), if any.
pub(crate) async fn job_publish_environment(
    pool: &SqlitePool,
    job_id: &str,
    platform: &str,
) -> sqlx::Result<Option<String>> {
    let id: Option<Option<String>> = sqlx::query_scalar(
        "SELECT json_extract(config_snapshot, '$.publish_environments.' || ?2) FROM builds WHERE id = ?1",
    )
    .bind(job_id)
    .bind(platform)
    .fetch_optional(pool)
    .await?;
    Ok(id.flatten())
}

/// Environments with an approval rule that a build publishes to.
pub(crate) async fn job_approval_environments(
    pool: &SqlitePool,
    job_id: &str,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT e.id FROM builds b, json_each(b.config_snapshot, '$.publish_environments') j \
         JOIN project_environments e ON e.id = j.value AND e.project_id = b.project_id \
         WHERE b.id = ?1 AND e.approval_required = 1 \
           AND json_valid(b.config_snapshot) \
           AND json_type(b.config_snapshot, '$.publish_environments') = 'object' \
         ORDER BY e.position",
    )
    .bind(job_id)
    .fetch_all(pool)
    .await
}

/// What App Store publishing needs to know about a build.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub(crate) struct JobAppStore {
    /// `Some` when the build's workflow signs iOS with a library identity:
    /// that identity's export method, which replaces the pipeline's iOS
    /// signing settings. `Some(None)` is an identity that is gone or has no
    /// export method.
    pub identity_export: Option<Option<IosExportMethod>>,
    /// The build's file names an App Store Connect upload.
    pub file_upload: bool,
}

/// The iOS identity and file upload a build was created with.
pub(crate) async fn job_app_store(pool: &SqlitePool, job_id: &str) -> sqlx::Result<JobAppStore> {
    let row: Option<(Option<String>, i64)> = sqlx::query_as(
        "SELECT json_extract(config_snapshot, '$.signing_identities.ios'), \
                COALESCE(json_extract(config_snapshot, '$.app_store_upload'), 0) \
         FROM builds WHERE id = ?1",
    )
    .bind(job_id)
    .fetch_optional(pool)
    .await?;
    let Some((identity_id, file_upload)) = row else {
        return Ok(JobAppStore::default());
    };
    let identity_export = match identity_id {
        Some(identity_id) => {
            let summary: Option<String> = sqlx::query_scalar(
                "SELECT i.summary FROM project_signing_identities i \
                 JOIN builds b ON b.project_id = i.project_id \
                 WHERE i.id = ?1 AND b.id = ?2",
            )
            .bind(&identity_id)
            .bind(job_id)
            .fetch_optional(pool)
            .await?;
            Some(summary.and_then(|summary| {
                serde_json::from_str::<Summary>(&summary)
                    .ok()
                    .and_then(|summary| summary.export_method)
            }))
        }
        None => None,
    };
    Ok(JobAppStore {
        identity_export,
        file_upload: file_upload != 0,
    })
}

/// TestFlight groups the build's workflow settings chose, if any.
pub(crate) async fn job_testflight_groups(
    pool: &SqlitePool,
    job_id: &str,
) -> sqlx::Result<Option<Vec<String>>> {
    let groups: Option<Option<String>> = sqlx::query_scalar(
        "SELECT json_extract(config_snapshot, '$.testflight_groups') FROM builds WHERE id = ?1",
    )
    .bind(job_id)
    .fetch_optional(pool)
    .await?;
    Ok(groups
        .flatten()
        .and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok())
        .filter(|groups| !groups.is_empty()))
}

/// The App Review settings the build's file set, from the snapshot.
pub(crate) async fn job_app_store_review(
    pool: &SqlitePool,
    job_id: &str,
) -> sqlx::Result<Option<AppStoreReview>> {
    let review: Option<Option<String>> = sqlx::query_scalar(
        "SELECT json_extract(config_snapshot, '$.app_store_review') FROM builds \
         WHERE id = ?1 AND json_valid(config_snapshot)",
    )
    .bind(job_id)
    .fetch_optional(pool)
    .await?;
    Ok(review
        .flatten()
        .and_then(|json| serde_json::from_str(&json).ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn testflight_groups_are_cleaned() {
        let groups = |list: &[&str]| list.iter().map(|g| g.to_string()).collect::<Vec<_>>();
        assert_eq!(
            clean_testflight_groups(Some(&groups(&[" QA ", "", "QA", "Beta"]))).unwrap(),
            Some(groups(&["QA", "Beta"]))
        );
        assert_eq!(
            clean_testflight_groups(Some(&groups(&[" "]))).unwrap(),
            None
        );
        assert_eq!(clean_testflight_groups(None).unwrap(), None);
        assert!(clean_testflight_groups(Some(&groups(&["A, B"]))).is_err());
    }

    async fn pool() -> SqlitePool {
        let pool = crate::store::test_db::pool().await;
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u1', 'lead@example.com', 'sub', 'owner', 0, 0)",
            "INSERT INTO projects (id, name, created_by, created_at, updated_at) \
             VALUES ('p1', 'App', 'u1', 0, 0)",
            "INSERT INTO projects (id, name, created_by, created_at, updated_at) \
             VALUES ('p2', 'Other', 'u1', 0, 0)",
            "INSERT INTO pipelines (id, project_id, name, trigger_config, created_at, updated_at) \
             VALUES ('pl1', 'p1', 'Coin', '{}', 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        pool
    }

    #[allow(clippy::too_many_arguments)]
    async fn add_identity(
        pool: &SqlitePool,
        id: &str,
        project: &str,
        name: &str,
        kind: &str,
        summary: &str,
        key: &[u8],
        material: &Material,
    ) {
        sqlx::query(
            "INSERT INTO project_signing_identities (id, project_id, name, kind, summary, material_encrypted, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0)",
        )
        .bind(id)
        .bind(project)
        .bind(name)
        .bind(kind)
        .bind(summary)
        .bind(crypto::encrypt(&serde_json::to_string(material).unwrap(), key).unwrap())
        .execute(pool)
        .await
        .unwrap();
    }

    fn keystore() -> Material {
        Material::AndroidKeystore {
            keystore_filename: "upload.jks".into(),
            keystore_base64: "a2V5".into(),
            store_password: "store".into(),
            key_alias: "upload".into(),
            key_password: "key".into(),
        }
    }

    fn ios(export_method: IosExportMethod) -> Material {
        Material::IosDistribution {
            team_id: "TEAM123456".into(),
            export_method,
            p12_filename: "dist.p12".into(),
            p12_base64: "cDEy".into(),
            p12_password: "pw".into(),
            profiles: Vec::new(),
        }
    }

    #[tokio::test]
    async fn workflows_resolve_identities_by_name_or_settings() {
        let pool = pool().await;
        let key = [3u8; 32];
        add_identity(
            &pool,
            "a1",
            "p1",
            "coin-upload",
            "android_keystore",
            "{}",
            &key,
            &keystore(),
        )
        .await;
        add_identity(
            &pool,
            "i-adhoc",
            "p1",
            "coin-adhoc",
            "ios_distribution",
            r#"{"export_method":"ad_hoc"}"#,
            &key,
            &ios(IosExportMethod::AdHoc),
        )
        .await;
        add_identity(
            &pool,
            "i-store",
            "p1",
            "coin-store",
            "ios_distribution",
            r#"{"export_method":"app_store"}"#,
            &key,
            &ios(IosExportMethod::AppStore),
        )
        .await;
        add_identity(
            &pool,
            "x1",
            "p2",
            "elsewhere",
            "android_keystore",
            "{}",
            &key,
            &keystore(),
        )
        .await;

        let named = SigningSpec {
            android: Some("coin-upload".into()),
            ios: Some("coin-store".into()),
        };
        let binding =
            resolve_workflow_binding(&pool, "p1", "pl1", Some("release"), &named, true, &[])
                .await
                .unwrap();
        assert_eq!(binding.android_identity_id.as_deref(), Some("a1"));
        assert_eq!(binding.ios_identity_id.as_deref(), Some("i-store"));
        assert!(!binding.publish_disabled);
        assert!(binding.app_store_upload);

        // Another project's identity is not found by name.
        let foreign = SigningSpec {
            android: Some("elsewhere".into()),
            ios: None,
        };
        let error =
            resolve_workflow_binding(&pool, "p1", "pl1", Some("release"), &foreign, false, &[])
                .await
                .unwrap_err();
        assert!(
            error.contains("'elsewhere', which is not in the project's signing identities"),
            "{error}"
        );

        // Ad hoc profiles cannot upload to App Store Connect.
        let adhoc = SigningSpec {
            android: None,
            ios: Some("coin-adhoc".into()),
        };
        let error =
            resolve_workflow_binding(&pool, "p1", "pl1", Some("release"), &adhoc, true, &[])
                .await
                .unwrap_err();
        assert!(error.contains("holds ad hoc profiles"), "{error}");
        // A kind mismatch is named.
        let wrong = SigningSpec {
            android: Some("coin-store".into()),
            ios: None,
        };
        assert!(
            resolve_workflow_binding(&pool, "p1", "pl1", None, &wrong, false, &[])
                .await
                .unwrap_err()
                .contains("ios_distribution identity")
        );

        // Workflow settings replace the file's names and can stop publishing.
        sqlx::query(
            "INSERT INTO pipeline_workflow_settings (pipeline_id, workflow, ios_identity_id, publish_enabled, updated_at) \
             VALUES ('pl1', 'adhoc', 'i-adhoc', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let binding =
            resolve_workflow_binding(&pool, "p1", "pl1", Some("adhoc"), &named, true, &[])
                .await
                .unwrap();
        assert_eq!(binding.ios_identity_id.as_deref(), Some("i-adhoc"));
        assert!(binding.publish_disabled);
        assert!(!binding.app_store_upload);

        // The runner gets the material of the identity in the snapshot.
        let mut snapshot = serde_json::json!({});
        WorkflowBinding {
            android_identity_id: Some("a1".into()),
            ios_identity_id: Some("i-store".into()),
            publish_disabled: true,
            approval_required: None,
            testflight_groups: Some(vec!["QA".into()]),
            app_store_upload: false,
            ..WorkflowBinding::default()
        }
        .write_to(&mut snapshot);
        sqlx::query(
            "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, config_snapshot, queued_at, created_at, updated_at) \
             VALUES ('b1', 'p1', 'pl1', 1, 'running', 'manual', ?1, 0, 0, 0)",
        )
        .bind(snapshot.to_string())
        .execute(&pool)
        .await
        .unwrap();
        let android = job_android_release_profile(&pool, &key, "b1")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(android.key_alias, "upload");
        let bundle = job_ios_bundle(&pool, &key, "b1").await.unwrap().unwrap();
        assert_eq!(bundle.export_method, IosExportMethod::AppStore);
        assert_eq!(bundle.mode, IosSigningMode::Manual);
        assert!(job_publish_disabled(&pool, "b1").await.unwrap());
        assert_eq!(
            job_testflight_groups(&pool, "b1").await.unwrap(),
            Some(vec!["QA".to_string()])
        );
    }

    async fn add_build(pool: &SqlitePool, id: &str, number: i64, snapshot: serde_json::Value) {
        sqlx::query(
            "INSERT INTO builds (id, project_id, pipeline_id, build_number, status, trigger_type, config_snapshot, queued_at, created_at, updated_at) \
             VALUES (?1, 'p1', 'pl1', ?2, 'running', 'manual', ?3, 0, 0, 0)",
        )
        .bind(id)
        .bind(number)
        .bind(snapshot.to_string())
        .execute(pool)
        .await
        .unwrap();
    }

    /// A build held for a track's approval is decided, listed and emailed
    /// to that track's approvers: a named developer, not a maintainer.
    #[tokio::test]
    async fn track_approvers_decide_see_and_hear_about_held_builds() {
        use crate::project_rbac::{EffectiveProjectRole, person_project_role};

        let pool = pool().await;
        for statement in [
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u-dev', 'dev@example.com', 'sub-dev', 'developer', 0, 0)",
            "INSERT INTO users (id, email, oidc_subject, role, created_at, updated_at) \
             VALUES ('u-lead', 'maint@example.com', 'sub-lead', 'developer', 0, 0)",
            "INSERT INTO project_members (id, project_id, user_id, role, created_by, created_at, updated_at) VALUES ('m1', 'p1', 'u-dev', 'developer', 'u1', 0, 0)",
            "INSERT INTO project_members (id, project_id, user_id, role, created_by, created_at, updated_at) VALUES ('m2', 'p1', 'u-lead', 'maintainer', 'u1', 0, 0)",
            "INSERT INTO project_environments (id, project_id, env_key, name, position, store, track, approval_required, policy_json, created_at, updated_at) \
             VALUES ('e-prod', 'p1', 'production', 'Production', 1, 'google_play', 'production', 1, '{}', 0, 0)",
            "INSERT INTO environment_approvers (environment_id, user_id, created_at) VALUES ('e-prod', 'u-dev', 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        add_build(
            &pool,
            "b-held",
            1,
            serde_json::json!({ "publish_environments": { "android": "e-prod" } }),
        )
        .await;
        add_build(&pool, "b-plain", 2, serde_json::json!({})).await;
        sqlx::query("UPDATE builds SET status = 'queued', approval_state = 'pending', approval_requested_at = 0")
            .execute(&pool)
            .await
            .unwrap();

        let role = |user: &'static str| {
            let pool = pool.clone();
            async move {
                person_project_role(&pool, user, "developer", "p1")
                    .await
                    .unwrap()
            }
        };
        let may = |user: &'static str, build: &'static str| {
            let pool = pool.clone();
            async move {
                let role = person_project_role(&pool, user, "developer", "p1")
                    .await
                    .unwrap();
                crate::builds::may_decide_build_approval(&pool, "p1", build, &role, user)
                    .await
                    .unwrap()
            }
        };
        assert!(matches!(
            role("u-dev").await,
            EffectiveProjectRole::Member(_)
        ));
        assert!(may("u-dev", "b-held").await);
        assert!(!may("u-lead", "b-held").await);
        // Without a track, maintainers decide as before.
        assert!(!may("u-dev", "b-plain").await);
        assert!(may("u-lead", "b-plain").await);

        let inbox = |user: &'static str| {
            let pool = pool.clone();
            async move {
                crate::personal::inbox_for(&pool, user, "x@example.com", "developer", 0)
                    .await
                    .unwrap()
                    .into_iter()
                    .filter(|item| item.id.starts_with("approval:"))
                    .map(|item| item.id)
                    .collect::<Vec<_>>()
            }
        };
        assert_eq!(inbox("u-dev").await, vec!["approval:b-held".to_string()]);
        assert_eq!(inbox("u-lead").await, vec!["approval:b-plain".to_string()]);

        assert!(
            crate::builds::person_may_approve_for_environments(
                &pool,
                "p1",
                "u-dev",
                "developer",
                &["e-prod".to_string()],
            )
            .await
            .unwrap()
        );
        assert!(
            !crate::builds::person_may_approve_for_environments(
                &pool,
                "p1",
                "u-lead",
                "developer",
                &["e-prod".to_string()],
            )
            .await
            .unwrap()
        );
    }

    /// A file's App Review settings reach the release monitor's settings.
    #[tokio::test]
    async fn app_review_settings_from_the_file_are_kept_for_the_monitor() {
        use oore_contract::pipeline_config::AppStorePublishSpec;
        use oore_contract::{AppStoreDestination, AppStorePublishConfig, AppStoreReleaseType};

        let spec: AppStorePublishSpec = serde_json::from_value(serde_json::json!({
            "destination": "app_store",
            "submit_for_review": true,
            "release_type": "manual",
        }))
        .unwrap();
        let review = AppStoreReview::from_spec(&spec).unwrap();
        let testflight: AppStorePublishSpec =
            serde_json::from_value(serde_json::json!({ "destination": "testflight" })).unwrap();
        assert!(AppStoreReview::from_spec(&testflight).is_none());

        let pool = pool().await;
        let mut snapshot = serde_json::json!({});
        WorkflowBinding {
            app_store_review: Some(review.clone()),
            ..WorkflowBinding::default()
        }
        .write_to(&mut snapshot);
        add_build(&pool, "b-review", 1, snapshot).await;
        assert_eq!(
            job_app_store_review(&pool, "b-review").await.unwrap(),
            Some(review.clone())
        );

        let mut config = AppStorePublishConfig {
            phased_release: true,
            ..AppStorePublishConfig::default()
        };
        review.apply(&mut config);
        assert_eq!(config.destination, AppStoreDestination::AppStore);
        assert!(config.submit_for_review);
        assert!(config.phased_release, "fields the file leaves out stay");
        assert_eq!(config.release_type, AppStoreReleaseType::Manual);
    }

    /// A workflow that signs with an App Store identity from the library
    /// uploads with the app's App Store Connect key, though the pipeline's
    /// own iOS signing is ad hoc and its App Store settings are off.
    #[tokio::test]
    async fn app_store_uploads_follow_the_workflow_identity_and_the_app_key() {
        use crate::app_store_publish::{publishing_enabled, runner_plan};

        let pool = pool().await;
        let key = [3u8; 32];
        for (id, name, export) in [
            ("i-adhoc", "coin-adhoc", IosExportMethod::AdHoc),
            ("i-store", "coin-store", IosExportMethod::AppStore),
        ] {
            add_identity(
                &pool,
                id,
                "p1",
                name,
                "ios_distribution",
                &format!(r#"{{"export_method":"{}"}}"#, export.as_str()),
                &key,
                &ios(export),
            )
            .await;
        }
        sqlx::query(
            "INSERT INTO pipeline_ios_signing_settings (id, pipeline_id, enabled, mode, export_method, created_at, updated_at) \
             VALUES ('s1', 'pl1', 1, 'manual', 'ad_hoc', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO app_store_connect_keys (id, name, key_id, issuer_id, private_key_encrypted, created_at, updated_at) \
             VALUES ('k1', 'Team', 'APPKEY1234', 'issuer', ?1, 0, 0)",
        )
        .bind(crypto::encrypt("app-pem", &key).unwrap())
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO project_store_connections (id, project_id, store, app_store_connect_key_id, created_at, updated_at) \
             VALUES ('c1', 'p1', 'app_store', 'k1', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let release = |file_upload: bool| {
            let mut snapshot = serde_json::json!({});
            WorkflowBinding {
                ios_identity_id: Some("i-store".into()),
                app_store_upload: file_upload,
                ..WorkflowBinding::default()
            }
            .write_to(&mut snapshot);
            snapshot
        };
        add_build(&pool, "b-release", 1, release(true)).await;
        add_build(&pool, "b-release-settings", 2, release(false)).await;
        add_build(
            &pool,
            "b-adhoc",
            3,
            serde_json::json!({ "signing_identities": { "ios": "i-adhoc" }, "app_store_upload": true }),
        )
        .await;
        add_build(&pool, "b-plain", 4, serde_json::json!({})).await;

        let plan = |job: &'static str| {
            let pool = pool.clone();
            async move {
                let app_store = job_app_store(&pool, job).await.unwrap();
                runner_plan(&pool, &key, "pl1", app_store).await.unwrap()
            }
        };

        // The file's upload needs no App Store settings on the pipeline.
        let uploaded = plan("b-release").await.expect("release uploads");
        assert!(uploaded.config.enabled);
        assert_eq!(uploaded.credentials.key_id, "APPKEY1234");
        assert_eq!(uploaded.credentials.private_key_pem, "app-pem");
        assert!(publishing_enabled(&pool, "pl1", "b-release").await.unwrap());
        // Ad hoc profiles never upload, and nothing turns the others on.
        assert!(plan("b-adhoc").await.is_none());
        assert!(plan("b-release-settings").await.is_none());
        assert!(plan("b-plain").await.is_none());

        // With the settings on, the library identity decides the export and
        // the pipeline's ad hoc signing keeps other builds from uploading.
        sqlx::query(
            "INSERT INTO pipeline_publish_targets (id, pipeline_id, store, enabled, config, created_at, updated_at) \
             VALUES ('t1', 'pl1', 'app_store', 1, '{\"enabled\":true,\"destination\":\"testflight\",\"testflight_groups\":[\"QA\"]}', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let settings = plan("b-release-settings").await.expect("settings upload");
        assert_eq!(settings.config.testflight_groups, vec!["QA"]);
        assert!(plan("b-plain").await.is_none());
        assert!(!publishing_enabled(&pool, "pl1", "b-plain").await.unwrap());
        assert!(plan("b-adhoc").await.is_none());
    }

    /// `publish.environment` resolves to the app's environment of the right
    /// store, its approval rule holds the build, and the publish plan takes
    /// the environment's track and policy.
    #[tokio::test]
    async fn publish_environments_bind_and_resolve() {
        use oore_contract::BuildPlatform;
        use oore_contract::pipeline_config::{EnvironmentPublishSpec, PlannedPublish};

        let pool = pool().await;
        for statement in [
            "INSERT INTO project_environments (id, project_id, env_key, name, position, store, track, approval_required, policy_json, created_at, updated_at) \
             VALUES ('e-beta', 'p1', 'beta', 'Beta', 1, 'google_play', 'beta', 0, '{\"steps\":[0.1,0.5,1.0]}', 0, 0)",
            "INSERT INTO project_environments (id, project_id, env_key, name, position, store, track, approval_required, policy_json, created_at, updated_at) \
             VALUES ('e-prod', 'p1', 'production', 'Production', 2, 'google_play', 'production', 1, '{}', 0, 0)",
            "INSERT INTO project_environments (id, project_id, env_key, name, position, store, track, approval_required, submit_for_review, policy_json, created_at, updated_at) \
             VALUES ('e-store', 'p1', 'store', 'App Store', 3, 'app_store', 'app_store', 0, 1, '{\"steps\":[0.5,1.0]}', 0, 0)",
            "INSERT INTO project_environments (id, project_id, env_key, name, position, store, track, approval_required, policy_json, created_at, updated_at) \
             VALUES ('e-qa', 'p1', 'qa', 'QA', 4, 'app_store', 'QA testers', 0, '{}', 0, 0)",
            "INSERT INTO pipeline_workflow_settings (pipeline_id, workflow, approval_required, updated_at) \
             VALUES ('pl1', 'release', 0, 0)",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        let env = |platform: BuildPlatform, key: &str| PlannedPublish {
            spec: EnvironmentPublishSpec {
                environment: key.into(),
                platform,
            },
            source: "targets.x.publish.environment".into(),
            error: None,
        };
        let none = SigningSpec::default();
        let bind = |envs: Vec<PlannedPublish<EnvironmentPublishSpec>>| {
            let pool = pool.clone();
            let none = none.clone();
            async move {
                resolve_workflow_binding(&pool, "p1", "pl1", Some("release"), &none, false, &envs)
                    .await
            }
        };

        let binding = bind(vec![env(BuildPlatform::Android, "beta")])
            .await
            .unwrap();
        assert_eq!(
            binding.publish_environments,
            vec![("android".to_string(), "e-beta".to_string())]
        );
        assert_eq!(binding.approval_required, Some(false));
        assert!(!binding.environment_approval);

        // An approval rule holds the build, though the workflow says no.
        let binding = bind(vec![env(BuildPlatform::Android, "production")])
            .await
            .unwrap();
        assert_eq!(binding.approval_required, Some(true));
        assert!(binding.environment_approval);

        assert!(
            bind(vec![env(BuildPlatform::Android, "staging")])
                .await
                .unwrap_err()
                .contains("'staging', which this app does not have")
        );
        assert!(
            bind(vec![env(BuildPlatform::Ios, "beta")])
                .await
                .unwrap_err()
                .contains("which releases to Google Play; pick an environment on the App Store")
        );

        let mut snapshot = serde_json::json!({});
        bind(vec![
            env(BuildPlatform::Android, "production"),
            env(BuildPlatform::Ios, "store"),
        ])
        .await
        .unwrap()
        .write_to(&mut snapshot);
        add_build(&pool, "b-env", 1, snapshot).await;
        assert_eq!(
            job_publish_environment(&pool, "b-env", "ios")
                .await
                .unwrap(),
            Some("e-store".to_string())
        );
        assert_eq!(
            job_approval_environments(&pool, "b-env").await.unwrap(),
            vec!["e-prod".to_string()]
        );
        add_build(&pool, "b-none", 2, serde_json::json!({})).await;
        // A deleted environment never falls back to the pipeline's settings.
        add_build(
            &pool,
            "b-gone",
            3,
            serde_json::json!({ "publish_environments": { "android": "e-gone" } }),
        )
        .await;
        assert!(matches!(
            crate::pipeline_publish::job_environment(&pool, "b-gone", "android")
                .await
                .unwrap(),
            Some(None)
        ));
        assert!(
            crate::pipeline_publish::job_environment(&pool, "b-none", "android")
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            job_approval_environments(&pool, "b-none")
                .await
                .unwrap()
                .is_empty()
        );

        // Google Play: the environment's track and first step, with the
        // app's connection when the pipeline has no Google Play settings.
        sqlx::query(
            "INSERT INTO project_store_connections (id, project_id, store, service_account_secret, app_identifier, created_at, updated_at) \
             VALUES ('c1', 'p1', 'google_play', 'PLAY_KEY', 'com.example.coin', 0, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let beta = crate::environments::load_environment(&pool, "p1", "e-beta")
            .await
            .unwrap();
        let play = crate::pipeline_publish::environment_google_play(&pool, "pl1", &beta)
            .await
            .unwrap()
            .unwrap();
        assert!(play.enabled);
        assert_eq!(play.track, "beta");
        assert_eq!(play.rollout_percent, Some(10.0));
        assert_eq!(play.service_account_secret, "PLAY_KEY");
        assert_eq!(play.package_name.as_deref(), Some("com.example.coin"));

        // App Store: the app_store track submits as the environment says;
        // another track is a TestFlight group.
        let mut config = oore_contract::AppStorePublishConfig::default();
        let store = crate::environments::load_environment(&pool, "p1", "e-store")
            .await
            .unwrap();
        crate::pipeline_publish::apply_app_store_environment(&mut config, &store);
        assert_eq!(
            config.destination,
            oore_contract::AppStoreDestination::AppStore
        );
        assert!(config.submit_for_review && config.phased_release);
        let qa = crate::environments::load_environment(&pool, "p1", "e-qa")
            .await
            .unwrap();
        crate::pipeline_publish::apply_app_store_environment(&mut config, &qa);
        assert_eq!(
            config.destination,
            oore_contract::AppStoreDestination::Testflight
        );
        assert_eq!(config.testflight_groups, vec!["QA testers"]);
        assert!(!config.submit_for_review && !config.phased_release);
    }
}
