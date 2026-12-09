//! Standalone binary that prints the Oore CI OpenAPI 3.1 specification to stdout.
//!
//! Usage:
//!   cargo run -p oore-contract --features openapi --bin openapi-export --locked > apps/docs/public/openapi.json
//!
//! This is used in CI (`make gen-openapi`) to generate a static spec file that
//! the Fumadocs site bundles and serves.

use utoipa::{
    Modify, OpenApi,
    openapi::security::{Http, HttpAuthScheme, SecurityScheme},
};

/// Root OpenAPI document — registers every path and schema.
///
/// Schemas are pulled from `oore_contract` types via `ToSchema`.
/// Paths are declared inline with the `paths(…)` list.
#[derive(OpenApi)]
#[openapi(
    info(
        title = "Oore CI API",
        version = "1.0.0",
        description = "REST API for Oore CI — a self-hosted, Flutter-first mobile CI and internal app distribution platform.\n\nThe backend daemon (`oored`) exposes this API on the configured listen address. All endpoints under `/v1/` use JSON request/response bodies unless noted otherwise.\n\n## Authentication\n\n- **Setup endpoints** (`/v1/setup/*`) are token-gated by a bootstrap session token and auto-disabled after setup completes.\n- **Auth endpoints** (`/v1/auth/*`) support Local Only login, single-use local recovery in Ready External Access mode, and configured OIDC or trusted-proxy flows.\n- **Protected API endpoints** declare their session, API, or runner bearer-token requirement individually.\n- **Callbacks, webhooks, metrics, readiness, and signed-token delivery routes** use their route-specific public, state, signature, or token contract instead of a global bearer requirement.\n\n## Base URL\n\nSince Oore CI is self-hosted, the base URL is your daemon's listen address (e.g. `http://localhost:8787`).",
        license(name = "MIT", url = "https://github.com/oore-ci/oore.build/blob/master/LICENSE"),
        contact(name = "Oore CI", url = "https://oore.build"),
    ),
    servers(
        (url = "http://localhost:8787", description = "Local development (default)"),
        (url = "https://ci.example.com", description = "Self-hosted instance (replace with your URL)"),
    ),
    paths(
        // ── Health ──
        operations::healthz,
        operations::readyz,
        // ── System ──
        operations::metrics,
        // ── Setup ──
        operations::get_setup_status,
        operations::get_openapi_spec,
        operations::get_instance_meta,
        operations::frontend_pair,
        operations::verify_bootstrap_token,
        operations::setup_preferences,
        operations::configure_oidc,
        operations::setup_trusted_proxy_configure,
        operations::setup_oidc_start,
        operations::setup_oidc_verify,
        operations::setup_owner_claim_trusted_proxy,
        operations::setup_local_owner_create,
        operations::complete_setup,
        operations::get_setup_summary,
        // ── Auth ──
        operations::oidc_start,
        operations::oidc_callback,
        operations::local_login,
        operations::trusted_proxy_login,
        operations::logout,
        operations::start_device_login,
        operations::poll_device_login,
        operations::get_device_login,
        operations::approve_device_login,
        operations::deny_device_login,
        operations::get_mcp_oauth_request,
        operations::approve_mcp_oauth_request,
        operations::deny_mcp_oauth_request,
        // ── Runtime updates ──
        operations::get_runtime_update_status,
        operations::start_runtime_update,
        operations::get_runtime_update_preflight,
        // ── Users ──
        operations::get_me,
        operations::list_users,
        operations::invite_user,
        operations::create_service_account,
        operations::update_user_role,
        operations::delete_user,
        operations::re_enable_user,
        // ── Instance Settings ──
        operations::get_artifact_storage_settings,
        operations::update_artifact_storage_settings,
        operations::get_instance_preferences,
        operations::update_instance_preferences,
        operations::get_ai_settings,
        operations::update_ai_settings,
        operations::test_ai_settings,
        operations::get_external_access_network_settings,
        operations::update_external_access_network_settings,
        operations::get_external_access_trusted_proxy_settings,
        operations::update_external_access_trusted_proxy_settings,
        operations::get_external_access_preflight,
        operations::get_external_access_oidc,
        operations::configure_external_access_oidc,
        operations::test_oidc_connection,
        // ── Retention Policy ──
        operations::get_retention_policy,
        operations::update_retention_policy,
        operations::get_retention_last_cleanup,
        operations::get_project_retention,
        operations::update_project_retention,
        operations::delete_project_retention,
        // ── Integrations ──
        operations::list_integrations,
        operations::get_integration,
        operations::delete_integration,
        operations::list_repositories,
        operations::list_source_repositories,
        operations::repository_avatar,
        operations::list_installations,
        operations::sync_installations,
        operations::github_start,
        operations::github_complete,
        operations::github_create_page,
        operations::github_callback,
        operations::github_installed,
        operations::gitlab_start,
        operations::gitlab_authorize,
        operations::gitlab_callback,
        operations::check_gitlab_personal_token,
        operations::replace_gitlab_personal_token,
        operations::rotate_gitlab_repository_webhook_secret,
        operations::browse_local_git_directories,
        operations::create_local_git_integration,
        operations::list_local_git_integrations,
        operations::delete_local_git_integration,
        operations::list_operator_incidents,
        operations::mark_operator_incident_read,
        // ── Projects ──
        operations::create_project,
        operations::create_sample_project,
        operations::list_projects,
        operations::get_project,
        operations::update_project,
        operations::delete_project,
        operations::discover_repository_workflows,
        operations::detect_project_app,
        operations::add_project_favorite,
        operations::remove_project_favorite,
        operations::get_notification_preferences,
        operations::update_notification_preferences,
        operations::get_inbox,
        operations::get_weekly_digest,
        operations::send_weekly_digest,
        operations::list_repository_config_files,
        operations::refresh_repository_config_files,
        // ── Project Members ──
        operations::list_project_members,
        operations::list_project_member_candidates,
        operations::add_project_member,
        operations::update_project_member,
        operations::remove_project_member,
        // ── Pipelines ──
        operations::create_pipeline,
        operations::list_pipelines,
        operations::list_all_pipelines,
        operations::get_pipeline,
        operations::list_pipeline_workflows,
        operations::list_pipeline_workflow_settings,
        operations::update_pipeline_workflow_settings,
        operations::list_signing_identities,
        operations::create_signing_identity,
        operations::update_signing_identity,
        operations::delete_signing_identity,
        operations::update_pipeline,
        operations::delete_pipeline,
        operations::validate_pipeline,
        operations::plan_pipeline,
        operations::export_pipeline_yaml,
        operations::import_pipeline_yaml,
        // ── Pipeline Signing (Android) ──
        operations::get_pipeline_android_signing,
        operations::update_pipeline_android_signing,
        // ── Pipeline Signing (iOS) ──
        operations::get_pipeline_ios_signing,
        operations::update_pipeline_ios_signing,
        operations::sync_pipeline_ios_signing,
        operations::get_pipeline_app_store_publish,
        operations::update_pipeline_app_store_publish,
        operations::list_pipeline_ios_devices,
        operations::register_pipeline_ios_device,
        // ── Pipeline Publishing ──
        operations::get_pipeline_google_play_publish,
        operations::get_pipeline_publish_readiness,
        operations::update_pipeline_google_play_publish,
        operations::test_pipeline_google_play_credentials,
        // ── App Stores ──
        operations::get_project_stores,
        operations::update_project_google_play_connection,
        operations::delete_project_google_play_connection,
        operations::test_project_google_play_connection,
        operations::update_project_app_store_connection,
        operations::delete_project_app_store_connection,
        operations::test_project_app_store_connection,
        // ── Store Credentials ──
        operations::list_app_store_connect_keys,
        operations::create_app_store_connect_key,
        operations::update_app_store_connect_key,
        operations::delete_app_store_connect_key,
        // ── Secrets ──
        operations::list_instance_secrets,
        operations::create_instance_secret,
        operations::rotate_instance_secret,
        operations::delete_instance_secret,
        operations::list_project_secrets,
        operations::create_project_secret,
        operations::rotate_project_secret,
        operations::delete_project_secret,
        operations::list_pipeline_secrets,
        operations::create_pipeline_secret,
        operations::rotate_pipeline_secret,
        operations::delete_pipeline_secret,
        // ── Builds ──
        operations::create_build,
        operations::preview_build_changelog,
        operations::list_builds,
        operations::list_build_actors,
        operations::get_build_insights,
        operations::get_build_trends,
        operations::get_build_failure_hint,
        operations::get_build_diagnosis,
        operations::get_build_explanation,
        operations::explain_build,
        operations::get_build_rehearsal,
        operations::get_release_notes,
        operations::update_release_notes,
        operations::draft_release_notes,
        operations::list_release_freezes,
        operations::set_release_freeze,
        operations::delete_release_freeze,
        operations::get_build,
        operations::list_build_installs,
        operations::list_build_shares,
        operations::send_build_to_group,
        operations::keep_build,
        operations::unkeep_build,
        operations::list_latest_install_links,
        operations::create_latest_install_link,
        operations::delete_latest_install_link,
        operations::list_tester_groups,
        operations::create_tester_group,
        operations::update_tester_group,
        operations::delete_tester_group,
        operations::list_recent_feedback,
        operations::create_device_registration,
        operations::get_device_registration,
        operations::get_web_push_config,
        operations::subscribe_web_push,
        operations::unsubscribe_web_push,
        operations::send_test_web_push,
        operations::cancel_build,
        operations::approve_build,
        operations::reject_build,
        operations::rerun_build,
        operations::retry_build_step,
        operations::list_build_feedback,
        operations::create_build_feedback,
        operations::get_build_feedback_screenshot,
        // ── Releases ──
        operations::list_releases,
        operations::get_store_vitals,
        operations::refresh_store_vitals,
        operations::create_release,
        operations::get_release,
        operations::raise_release,
        operations::pause_release,
        operations::resume_release,
        operations::halt_release,
        operations::complete_release,
        operations::approve_release,
        operations::retry_release,
        operations::release_now_release,
        operations::resubmit_release,
        operations::pull_from_review_release,
        operations::mark_sent_for_review_release,
        operations::mark_rejected_release,
        operations::attach_schedule_release,
        operations::detach_schedule_release,
        operations::sync_store_releases,
        operations::list_release_events,
        // ── Environments ──
        operations::list_project_environments,
        operations::create_project_environment,
        operations::update_project_environment,
        operations::delete_project_environment,
        operations::get_promotion_readiness,
        operations::promote_build,
        operations::approve_promotion,
        operations::reject_promotion,
        // ── Audit Logs ──
        operations::list_audit_logs,
        operations::get_audit_log_activity,
        // ── API Tokens ──
        operations::list_api_tokens,
        operations::create_api_token,
        operations::revoke_api_token,
        // ── Approval Requests ──
        operations::list_approval_requests,
        operations::get_approval_request,
        operations::approve_approval_request,
        operations::deny_approval_request,
        // ── Runners ──
        operations::register_runner,
        operations::list_runners,
        operations::get_runner,
        operations::update_runner,
        operations::delete_runner,
        operations::purge_runner_caches,
        operations::runner_heartbeat,
        operations::claim_job,
        operations::gitlab_checkout_discovery,
        operations::gitlab_checkout_upload_pack,
        operations::update_job_status,
        operations::report_build_identity,
        operations::get_job_status,
        operations::get_job_android_signing,
        operations::get_job_ios_signing,
        operations::get_job_secrets,
        operations::get_job_publish_plan,
        operations::get_job_retry_artifacts,
        operations::report_job_publish_result,
        operations::report_job_rehearsal,
        operations::check_job_app_store_preflight,
        operations::report_job_test_results,
        operations::report_job_analysis,
        // ── Build Logs ──
        operations::append_build_logs,
        operations::get_build_logs,
        operations::stream_events,
        operations::stream_build_logs,
        operations::get_build_test_results,
        operations::get_build_analysis,
        operations::create_stream_token,
        // ── Artifacts ──
        operations::create_artifact,
        operations::complete_artifact,
        operations::abort_artifact,
        operations::list_artifacts,
        operations::list_project_artifacts,
        operations::list_build_artifacts,
        operations::get_build_size_report,
        operations::generate_download_link,
        operations::create_artifact_install_link,
        operations::get_ios_install_manifest,
        operations::upload_local_artifact,
        operations::download_local_artifact,
        operations::download_local_artifact_legacy,
        operations::get_ios_install_manifest_v1,
        operations::download_local_artifact_install,
        // ── Scoped Download Tokens (OOR-140) ──
        operations::create_scoped_download_token,
        operations::list_scoped_download_tokens,
        operations::revoke_scoped_download_token,
        operations::download_via_scoped_token,
        operations::download_via_scoped_token_v1,
        // ── Notification Channels ──
        operations::list_notification_channels,
        operations::create_notification_channel,
        operations::get_notification_channel,
        operations::update_notification_channel,
        operations::delete_notification_channel,
        operations::test_notification_channel,
        operations::list_notification_deliveries,
        // ── Webhooks ──
        operations::github_webhook,
        operations::gitlab_webhook,
    ),
    components(schemas(
        // Setup
        oore_contract::SetupState,
        oore_contract::SetupStatus,
        oore_contract::InstanceMeta,
        oore_contract::InstanceAuthMode,
        oore_contract::FrontendPairRequest,
        oore_contract::FrontendPairResponse,
        oore_contract::BootstrapTokenVerifyRequest,
        oore_contract::BootstrapTokenVerifyResponse,
        oore_contract::SetupPreferencesRequest,
        oore_contract::SetupPreferencesResponse,
        oore_contract::OidcConfigureRequest,
        oore_contract::OidcConfigureResponse,
        oore_contract::SetupTrustedProxyConfigureRequest,
        oore_contract::SetupTrustedProxyConfigureResponse,
        oore_contract::SetupOidcStartRequest,
        oore_contract::SetupOidcStartResponse,
        oore_contract::SetupOidcVerifyRequest,
        oore_contract::SetupOidcVerifyResponse,
        oore_contract::SetupTrustedProxyClaimOwnerResponse,
        oore_contract::SetupLocalOwnerCreateRequest,
        oore_contract::SetupLocalOwnerCreateResponse,
        oore_contract::SetupCompleteResponse,
        oore_contract::SetupSummaryResponse,
        oore_contract::ApiError,
        oore_contract::ApiErrorField,
        oore_contract::OkResponse,
        oore_contract::HealthResponse,
        oore_contract::StreamTokenResponse,
        oore_contract::WebhookResponse,
        oore_contract::BinaryPayload,
        // Auth
        oore_contract::OidcStartResponse,
        oore_contract::OidcCallbackResponse,
        oore_contract::LocalLoginRequest,
        oore_contract::LocalLoginResponse,
        oore_contract::AuthenticatedUser,
        oore_contract::LogoutResponse,
        // Runtime updates
        oore_contract::RuntimeUpdatePhase,
        oore_contract::RuntimeUpdateStatus,
        oore_contract::RuntimeUpdateCheckStatus,
        oore_contract::RuntimeUpdateCheck,
        oore_contract::RuntimeUpdatePreflight,
        // Users
        oore_contract::UserRole,
        oore_contract::UserStatus,
        oore_contract::UserKind,
        oore_contract::User,
        oore_contract::CreateServiceAccountRequest,
        oore_contract::CreateServiceAccountResponse,
        oore_contract::InviteUserRequest,
        oore_contract::InviteUserResponse,
        oore_contract::UpdateUserRoleRequest,
        oore_contract::UpdateUserRoleResponse,
        oore_contract::ReEnableUserResponse,
        oore_contract::ListUsersResponse,
        oore_contract::UserProfileResponse,
        // Integrations
        oore_contract::ScmProvider,
        oore_contract::IntegrationAuthMode,
        oore_contract::IntegrationStatus,
        oore_contract::Integration,
        oore_contract::IntegrationInstallation,
        oore_contract::IntegrationRepository,
        oore_contract::GitHubAppStartRequest,
        oore_contract::GitHubAppStartResponse,
        oore_contract::GitHubAppCompleteRequest,
        oore_contract::GitHubAppCompleteResponse,
        oore_contract::SyncInstallationsRequest,
        oore_contract::SyncInstallationsResponse,
        oore_contract::GitLabStartRequest,
        oore_contract::GitLabCompleteResponse,
        oore_contract::GitLabAuthorizeRequest,
        oore_contract::GitLabAuthorizeResponse,
        oore_contract::GitLabCredentialStatus,
        oore_contract::GitLabCredentialStatusResponse,
        oore_contract::ReplaceGitLabTokenRequest,
        oore_contract::GitLabRepositoryWebhookSecretResponse,
        oore_contract::LocalGitDirectoryEntry,
        oore_contract::LocalGitPathSuggestion,
        oore_contract::BrowseLocalGitDirectoriesResponse,
        oore_contract::CreateLocalGitIntegrationRequest,
        oore_contract::CreateLocalGitIntegrationResponse,
        oore_contract::ListIntegrationsResponse,
        oore_contract::IntegrationDetailResponse,
        oore_contract::OperatorIncidentStatus,
        oore_contract::OperatorIncidentSeverity,
        oore_contract::OperatorIncident,
        oore_contract::ListOperatorIncidentsResponse,
        oore_contract::ListInstallationsResponse,
        oore_contract::ListRepositoriesResponse,
        oore_contract::SourceRepository,
        oore_contract::ListSourceRepositoriesResponse,
        // Projects
        oore_contract::Project,
        oore_contract::CreateProjectRequest,
        oore_contract::CreateProjectResponse,
        oore_contract::UpdateProjectRequest,
        oore_contract::ProjectDetailResponse,
        oore_contract::ProjectSetupProgress,
        oore_contract::ProjectAppDetection,
        oore_contract::ListProjectsResponse,
        oore_contract::PersonalBuildEvents,
        oore_contract::NotificationPreferences,
        oore_contract::NotificationPreferencesResponse,
        oore_contract::InboxItemKind,
        oore_contract::InboxItem,
        oore_contract::InboxResponse,
        oore_contract::DigestPipeline,
        oore_contract::DigestRelease,
        oore_contract::DigestApp,
        oore_contract::DigestExpiry,
        oore_contract::WeeklyDigest,
        oore_contract::BuildQueueEstimate,
        oore_contract::RepositoryWorkflowExecutionPreview,
        oore_contract::RepositoryWorkflowPreview,
        oore_contract::DiscoverRepositoryWorkflowsResponse,
        oore_contract::PipelineFileState,
        oore_contract::PipelineWorkflowSummary,
        oore_contract::SigningSpec,
        oore_contract::PipelineWorkflowsResponse,
        oore_contract::PipelineHealthState,
        oore_contract::PipelineHealth,
        oore_contract::RepositoryConfigFilePipeline,
        oore_contract::RepositoryConfigFile,
        oore_contract::RepositoryConfigFilesResponse,
        oore_contract::SigningIdentityKind,
        oore_contract::SigningIdentityUse,
        oore_contract::SigningIdentityPipelineUse,
        oore_contract::SigningIdentityProfile,
        oore_contract::SigningIdentity,
        oore_contract::ListSigningIdentitiesResponse,
        oore_contract::AndroidKeystoreInput,
        oore_contract::IosProfileInput,
        oore_contract::IosDistributionInput,
        oore_contract::CreateSigningIdentityRequest,
        oore_contract::UpdateSigningIdentityRequest,
        oore_contract::SigningIdentityResponse,
        oore_contract::PipelineWorkflowSettings,
        oore_contract::ListPipelineWorkflowSettingsResponse,
        oore_contract::UpdatePipelineWorkflowSettingsRequest,
        // Project Members
        oore_contract::ProjectRole,
        oore_contract::ProjectMember,
        oore_contract::ProjectMemberCandidate,
        oore_contract::AddProjectMemberRequest,
        oore_contract::AddProjectMemberResponse,
        oore_contract::UpdateProjectMemberRequest,
        oore_contract::UpdateProjectMemberResponse,
        oore_contract::RemoveProjectMemberResponse,
        oore_contract::ListProjectMembersResponse,
        oore_contract::ListProjectMemberCandidatesResponse,
        // Pipelines
        oore_contract::BuildPlatform,
        oore_contract::BuildIsolation,
        oore_contract::PipelineCommandStages,
        oore_contract::PlatformBuildArgs,
        oore_contract::PlatformBuildCommands,
        oore_contract::PipelineEnvVar,
        oore_contract::PipelineExecutionConfig,
        oore_contract::TriggerConfig,
        oore_contract::ScheduleTrigger,
        oore_contract::ApprovalPolicy,
        oore_contract::SizeBudget,
        oore_contract::SizeBudgetMode,
        oore_contract::SizeBudgetRule,
        oore_contract::TargetSizeBudget,
        oore_contract::ConcurrencyPolicy,
        oore_contract::Pipeline,
        oore_contract::CreatePipelineRequest,
        oore_contract::CreatePipelineResponse,
        oore_contract::UpdatePipelineRequest,
        oore_contract::PipelineDetailResponse,
        oore_contract::ListPipelinesResponse,
        oore_contract::PipelineListing,
        oore_contract::ListAllPipelinesResponse,
        oore_contract::ValidatePipelineRequest,
        oore_contract::ValidatePipelineResponse,
        oore_contract::PlanPipelineRequest,
        oore_contract::PlanPipelineResponse,
        oore_contract::ExportPipelineYamlRequest,
        oore_contract::ExportPipelineYamlResponse,
        oore_contract::ImportPipelineYamlRequest,
        oore_contract::ImportPipelineYamlResponse,
        oore_contract::ImportedPlayPublish,
        oore_contract::PipelinePlanPreview,
        oore_contract::PipelinePlanStep,
        oore_contract::StepPhase,
        // Publishing
        oore_contract::GooglePlayReleaseNotesSource,
        oore_contract::GooglePlayPublishConfig,
        oore_contract::PipelineGooglePlayPublishResponse,
        oore_contract::GooglePlayCredentialsTestRequest,
        oore_contract::GooglePlayCredentialsTestResponse,
        oore_contract::RunnerPublishPlan,
        oore_contract::RunnerRehearsalPlan,
        oore_contract::RehearsalCheck,
        oore_contract::RunnerRehearsalReport,
        oore_contract::RunnerRehearsalReportResponse,
        oore_contract::RunnerAppStorePreflightRequest,
        oore_contract::RunnerAppStorePreflightResponse,
        oore_contract::RunnerRetryArtifact,
        oore_contract::RunnerRetryArtifactsResponse,
        oore_contract::PublishStore,
        oore_contract::RunnerPublishResult,
        // App Stores
        oore_contract::ProjectGooglePlayConnection,
        oore_contract::ProjectAppStoreConnection,
        oore_contract::ProjectStoreOverride,
        oore_contract::ProjectStoresResponse,
        oore_contract::UpdateProjectGooglePlayConnectionRequest,
        oore_contract::UpdateProjectAppStoreConnectionRequest,
        oore_contract::AppStoreConnectionTestResponse,
        // Store Credentials
        oore_contract::AppStoreConnectKeySummary,
        oore_contract::ListAppStoreConnectKeysResponse,
        oore_contract::AppStoreConnectKeyResponse,
        oore_contract::CreateAppStoreConnectKeyRequest,
        oore_contract::UpdateAppStoreConnectKeyRequest,
        // Secrets
        oore_contract::SecretScope,
        oore_contract::SecretSummary,
        oore_contract::ListSecretsResponse,
        oore_contract::CreateSecretRequest,
        oore_contract::RotateSecretRequest,
        oore_contract::SecretResponse,
        oore_contract::RunnerJobSecret,
        oore_contract::RunnerJobSecretsResponse,
        // Android Signing
        oore_contract::AndroidSigningBuildType,
        oore_contract::AndroidSigningProfileInput,
        oore_contract::AndroidSigningProfile,
        oore_contract::UpdatePipelineAndroidSigningRequest,
        oore_contract::PipelineAndroidSigningResponse,
        // iOS Signing
        oore_contract::IosSigningMode,
        oore_contract::IosExportMethod,
        oore_contract::IosCertificateInput,
        oore_contract::IosProvisioningProfileInput,
        oore_contract::IosApiCredentialInput,
        oore_contract::UpdatePipelineIosSigningRequest,
        oore_contract::IosProvisioningProfileSummary,
        oore_contract::PipelineIosSigningResponse,
        oore_contract::RegisteredIosDevice,
        oore_contract::ListPipelineIosDevicesResponse,
        oore_contract::RegisterIosDeviceRequest,
        oore_contract::RegisterIosDeviceResponse,
        oore_contract::SyncPipelineIosSigningResponse,
        oore_contract::AppStoreDestination,
        oore_contract::AppStoreReleaseNote,
        oore_contract::AppStorePublishConfig,
        oore_contract::PipelineAppStorePublishResponse,
        oore_contract::RunnerAppStoreUploadCredentials,
        oore_contract::RunnerAppStorePublishPlan,
        // Builds
        oore_contract::BuildStatus,
        oore_contract::RunnerPolicyBlockReason,
        oore_contract::TriggerType,
        oore_contract::Build,
        oore_contract::BuildEvent,
        oore_contract::CreateBuildRequest,
        oore_contract::CreateBuildResponse,
        oore_contract::BuildChangelogPreviewResponse,
        oore_contract::BuildDetailResponse,
        oore_contract::BuildRetryRef,
        oore_contract::BuildRetention,
        oore_contract::LatestInstallLink,
        oore_contract::CreateLatestInstallLinkRequest,
        oore_contract::ListLatestInstallLinksResponse,
        oore_contract::TesterGroupMember,
        oore_contract::TesterGroup,
        oore_contract::TesterGroupRequest,
        oore_contract::ListTesterGroupsResponse,
        oore_contract::SendBuildToGroupRequest,
        oore_contract::BuildShareRecipient,
        oore_contract::BuildShare,
        oore_contract::ListBuildSharesResponse,
        oore_contract::ArtifactInstall,
        oore_contract::ListArtifactInstallsResponse,
        oore_contract::DeviceRegistrationState,
        oore_contract::DeviceRegistration,
        oore_contract::CreateDeviceRegistrationRequest,
        oore_contract::RecentFeedback,
        oore_contract::ListRecentFeedbackResponse,
        oore_contract::WebPushConfig,
        oore_contract::WebPushSubscriptionRequest,
        oore_contract::WebPushUnsubscribeRequest,
        oore_contract::ListBuildsResponse,
        oore_contract::ListBuildActorsResponse,
        oore_contract::BuildOutcomeTotals,
        oore_contract::DurationPercentiles,
        oore_contract::BuildInsightsDay,
        oore_contract::BuildQueueSnapshot,
        oore_contract::ProjectBuildInsights,
        oore_contract::FailingPipelineInsights,
        oore_contract::BuildInsightsResponse,
        oore_contract::BuildTrendsResponse,
        oore_contract::FlakyTest,
        oore_contract::SlowerStep,
        oore_contract::BuildFailureHint,
        oore_contract::BuildDiagnosis,
        oore_contract::BuildDiagnosisStep,
        oore_contract::BuildDiagnosisTest,
        oore_contract::AiProvider,
        oore_contract::AiSettings,
        oore_contract::UpdateAiSettingsRequest,
        oore_contract::AiSettingsTestResponse,
        oore_contract::ExplanationConfidence,
        oore_contract::ExplainBuildRequest,
        oore_contract::ExplanationStatus,
        oore_contract::FailureCategory,
        oore_contract::ExplanationError,
        oore_contract::BuildExplanation,
        oore_contract::BuildFailureHintResponse,
        oore_contract::BuildRehearsalResponse,
        oore_contract::ReleaseFreeze,
        oore_contract::SetReleaseFreezeRequest,
        oore_contract::ListReleaseFreezesResponse,
        oore_contract::AppStoreListing,
        oore_contract::CancelBuildResponse,
        oore_contract::BuildApprovalState,
        oore_contract::BuildApproval,
        oore_contract::BuildApprovalRequest,
        oore_contract::BuildApprovalResponse,
        oore_contract::RerunBuildResponse,
        oore_contract::RetryBuildStepRequest,
        oore_contract::StepResult,
        // Releases
        oore_contract::ReleaseStore,
        oore_contract::StoreVitalKind,
        oore_contract::StoreVitalPoint,
        oore_contract::StoreVital,
        oore_contract::StoreErrorIssue,
        oore_contract::StoreAppVitals,
        oore_contract::StoreVitalsResponse,
        oore_contract::ReleaseState,
        oore_contract::ReleaseAction,
        oore_contract::ReleaseHealth,
        oore_contract::ReleaseApprovalGate,
        oore_contract::ReleasePolicy,
        oore_contract::Release,
        oore_contract::ReleaseHistoryEntry,
        oore_contract::ReleaseActivityEvent,
        oore_contract::ListReleasesResponse,
        oore_contract::ReleaseDetailResponse,
        oore_contract::ListReleaseActivityResponse,
        oore_contract::ReleaseActionRequest,
        oore_contract::ReleaseOrigin,
        oore_contract::BuildReleaseOutcome,
        oore_contract::StoreSyncRequest,
        oore_contract::StoreSyncResponse,
        oore_contract::ReadinessLevel,
        oore_contract::StoreReadinessItem,
        oore_contract::StoreReadinessResponse,
        oore_contract::PublishPreflight,
        oore_contract::AppStoreReleaseType,
        oore_contract::CreateReleaseRequest,
        // Environments
        oore_contract::ProjectEnvironment,
        oore_contract::ApproverRole,
        oore_contract::EnvironmentApprovers,
        oore_contract::EnvironmentApprover,
        oore_contract::EnvironmentApproversInput,
        oore_contract::PromotionState,
        oore_contract::EnvironmentPromotion,
        oore_contract::ListProjectEnvironmentsResponse,
        oore_contract::CreateProjectEnvironmentRequest,
        oore_contract::UpdateProjectEnvironmentRequest,
        oore_contract::CreatePromotionRequest,
        oore_contract::PromotionDecisionRequest,
        // Runners
        oore_contract::RunnerStatus,
        oore_contract::Runner,
        oore_contract::RunnerToolchainStatus,
        oore_contract::RunnerToolchainCheck,
        oore_contract::RunnerMetrics,
        oore_contract::RunnerDiskPressure,
        oore_contract::RegisterRunnerRequest,
        oore_contract::RegisterRunnerResponse,
        oore_contract::RunnerHeartbeatRequest,
        oore_contract::RunnerHeartbeatResponse,
        oore_contract::UpdateRunnerRequest,
        oore_contract::UpdateRunnerResponse,
        oore_contract::ClaimJobRequest,
        oore_contract::ClaimJobResponse,
        oore_contract::ClaimedJob,
        oore_contract::UpdateJobStatusRequest,
        oore_contract::ReportBuildIdentityRequest,
        oore_contract::RepositoryReleaseNotes,
        oore_contract::ReleaseNotesLocale,
        oore_contract::ReleaseNotesSource,
        oore_contract::VersionReleaseNotes,
        oore_contract::UpdateVersionReleaseNotesRequest,
        oore_contract::ReleaseNotesDraftResponse,
        oore_contract::BuildReference,
        oore_contract::ListRunnersResponse,
        oore_contract::JobStatusResponse,
        oore_contract::RunnerAndroidSigningProfile,
        oore_contract::RunnerAndroidSigningResponse,
        oore_contract::RunnerIosProvisioningProfile,
        oore_contract::RunnerIosSigningBundle,
        oore_contract::RunnerIosSigningResponse,
        // Artifacts
        oore_contract::ArtifactStorageProvider,
        oore_contract::ArtifactStorageSource,
        oore_contract::ArtifactStorageSettings,
        oore_contract::Artifact,
        oore_contract::ArtifactType,
        oore_contract::CreateArtifactRequest,
        oore_contract::CreateArtifactResponse,
        oore_contract::CompleteArtifactRequest,
        oore_contract::CompleteArtifactResponse,
        oore_contract::ListBuildArtifactsRequest,
        oore_contract::ListArtifactsResponse,
        oore_contract::ArtifactDownloadLinkResponse,
        oore_contract::ArtifactInstallPlatform,
        oore_contract::ArtifactInstallLinkResponse,
        oore_contract::CreateScopedDownloadTokenRequest,
        oore_contract::CreateScopedDownloadTokenResponse,
        oore_contract::ArtifactDownloadTokenSummary,
        oore_contract::ListArtifactDownloadTokensResponse,
        oore_contract::RevokeArtifactDownloadTokenResponse,
        oore_contract::ArtifactStorageSettingsResponse,
        oore_contract::UpdateArtifactStorageSettingsRequest,
        // Instance Settings
        oore_contract::KeyStorageMode,
        oore_contract::RuntimeMode,
        oore_contract::RemoteAuthMode,
        oore_contract::ExternalAccessNetworkSource,
        oore_contract::ExternalAccessNetworkSettings,
        oore_contract::ExternalAccessNetworkSettingsResponse,
        oore_contract::UpdateExternalAccessNetworkSettingsRequest,
        oore_contract::TrustedProxySettingsPublic,
        oore_contract::TrustedProxySettingsResponse,
        oore_contract::UpdateTrustedProxySettingsRequest,
        oore_contract::ExternalAccessPreflightCheck,
        oore_contract::ExternalAccessPreflightResponse,
        oore_contract::ConfigureExternalAccessOidcRequest,
        oore_contract::ConfigureExternalAccessOidcResponse,
        oore_contract::GetExternalAccessOidcResponse,
        oore_contract::TestOidcConnectionRequest,
        oore_contract::TestOidcConnectionResponse,
        oore_contract::InstancePreferences,
        oore_contract::InstancePreferencesResponse,
        oore_contract::UpdateInstancePreferencesRequest,
        // Retention Policy
        oore_contract::RetentionCleanupTarget,
        oore_contract::RetentionPolicy,
        oore_contract::RetentionPolicyResponse,
        oore_contract::UpdateRetentionPolicyRequest,
        oore_contract::ProjectRetentionOverride,
        oore_contract::EffectiveProjectRetentionResponse,
        oore_contract::UpdateProjectRetentionOverrideRequest,
        oore_contract::RetentionCleanupSummary,
        oore_contract::RetentionCleanupSummaryResponse,
        // Build Logs
        oore_contract::BuildLogChunk,
        oore_contract::BuildLogStream,
        oore_contract::AppendBuildLogsRequest,
        oore_contract::AppendBuildLogsResponse,
        oore_contract::BuildLogsResponse,
        // Live events
        oore_contract::BuildChangedEvent,
        oore_contract::RunnerChangedEvent,
        oore_contract::ReleaseChangedEvent,
        oore_contract::EventStreamReady,
        oore_contract::EventStreamResync,
        // Test results
        oore_contract::RunnerTestReport,
        oore_contract::RunnerTestFailure,
        oore_contract::BuildTestSummary,
        oore_contract::BuildTestStepResult,
        oore_contract::TestRunOutcome,
        oore_contract::BuildTestFailure,
        oore_contract::BuildTestResultsResponse,
        // Analyzer
        oore_contract::AnalyzerSeverity,
        oore_contract::AnalyzerDiagnostic,
        oore_contract::AnalyzerCounts,
        oore_contract::RunnerAnalyzerReport,
        oore_contract::BuildAnalysis,
        oore_contract::BuildAnalysisBaseline,
        oore_contract::BuildAnalysisResponse,
        // Tester feedback
        oore_contract::CreateBuildFeedbackRequest,
        oore_contract::BuildFeedback,
        oore_contract::ListBuildFeedbackResponse,
        // Artifact sizes
        oore_contract::BuildSizeBaseline,
        oore_contract::ArtifactSizeComparison,
        oore_contract::BuildSizeReport,
        // Notification Channels
        oore_contract::NotificationChannelType,
        oore_contract::SmtpTlsMode,
        oore_contract::SmtpConfig,
        oore_contract::UpdateSmtpConfig,
        oore_contract::SlackMention,
        oore_contract::NotificationDeliveryStatus,
        oore_contract::NotificationChannel,
        oore_contract::CreateNotificationChannelRequest,
        oore_contract::UpdateNotificationChannelRequest,
        oore_contract::NotificationChannelResponse,
        oore_contract::ListNotificationChannelsResponse,
        oore_contract::DeleteNotificationChannelResponse,
        oore_contract::TestNotificationChannelResponse,
        oore_contract::NotificationDelivery,
        oore_contract::ListNotificationDeliveriesResponse,
        // Audit Logs
        oore_contract::AuditLogEntry,
        oore_contract::AuditLogCategory,
        oore_contract::AuditLogActivityDay,
        oore_contract::AuditLogActivityResponse,
        oore_contract::ListAuditLogsResponse,
        // API Tokens
        oore_contract::TokenAbility,
        oore_contract::CreateApiTokenRequest,
        oore_contract::CreateApiTokenResponse,
        oore_contract::ApiTokenSummary,
        oore_contract::ListApiTokensResponse,
        oore_contract::RevokeApiTokenResponse,
        // Sign in from another device
        oore_contract::StartDeviceLoginRequest,
        oore_contract::StartDeviceLoginResponse,
        oore_contract::DeviceLoginTokenRequest,
        oore_contract::DeviceLoginStatus,
        oore_contract::DeviceLoginRequestSummary,
        oore_contract::ApproveDeviceLoginRequest,
        // Approval Requests
        oore_contract::ApprovalRequestStatus,
        oore_contract::ApprovalRequestResult,
        oore_contract::ApprovalRequest,
        oore_contract::ListApprovalRequestsResponse,
        // MCP sign-in with OAuth
        oore_contract::McpOAuthRequestStatus,
        oore_contract::McpOAuthRequestSummary,
        oore_contract::ApproveMcpOAuthRequest,
        oore_contract::McpOAuthDecision,
        operations::ReadinessResponse,
    )),
    tags(
        (name = "Health", description = "Health check endpoint"),
        (name = "Setup", description = "Initial instance setup flow (bootstrap token → mode-aware owner creation). Auto-disabled after setup completes."),
        (name = "Auth", description = "Mode-aware authentication and session management. Enabled only after setup is complete."),
        (name = "Users", description = "User management — invite, list, update roles, disable/re-enable."),
        (name = "Instance Settings", description = "Instance-wide configuration — artifact storage, key storage preferences."),
        (name = "Retention Policy", description = "Build retention and cleanup — automatic cleanup of old builds and artifacts based on age, count, or size policies."),
        (name = "Integrations", description = "SCM integrations — local git, GitHub App, and GitLab."),
        (name = "Projects", description = "Project CRUD — each project groups one or more pipelines."),
        (name = "Project Members", description = "Per-project role assignments for granular RBAC."),
        (name = "Pipelines", description = "Pipeline configuration — build platforms, commands, triggers, concurrency."),
        (name = "Pipeline Publishing", description = "Store publishing settings. The runner uploads from its own host after a successful build."),
        (name = "App Stores", description = "Google Play and App Store Connect, connected once per app. The app's pipelines upload with these connections and only pick a track."),
        (name = "Store Credentials", description = "App Store Connect API keys shared by every pipeline of the instance. Private keys are encrypted at rest and never returned."),
        (name = "Secrets", description = "Write-only secrets scoped to the instance, a project or a pipeline. Values are encrypted at rest, referenced as ${{ secrets.NAME }} and never returned."),
        (name = "Pipeline Signing", description = "Code signing configuration — Android keystores, iOS certificates/profiles."),
        (name = "Builds", description = "Build lifecycle — queue, list, detail, cancel."),
        (name = "Releases", description = "Store releases — staged rollout records with pause, halt, resume, complete and approval."),
        (name = "Environments", description = "Release environments on a project, such as internal, beta and production, and promotion of a build between them without a new build."),
        (name = "Runners", description = "Build runner management — register, heartbeat, job claim/status."),
        (name = "Build Logs", description = "Build log ingestion and retrieval — append, paginated fetch, SSE streaming."),
        (name = "Events", description = "Live build, runner and release changes over SSE."),
        (name = "Artifacts", description = "Build artifact management — upload, list, download via signed URLs."),
        (name = "Notification Channels", description = "Outbound notification channel configuration — webhook, Mattermost."),
        (name = "Audit Logs", description = "Read-only audit trail of all user and system actions."),
        (name = "API Tokens", description = "API token management — create, list, and revoke tokens for programmatic access."),
        (name = "Approval Requests", description = "Calls that wait for a person (\"ask a person first\"). A token can mark abilities with `approval_abilities`. A POST, PUT, PATCH or DELETE that needs one of them does not run: it answers 202 with an `ApprovalRequest` and a `Location` header. After a person approves it, the call runs once as the token and its answer is kept on the request."),
        (name = "Webhooks", description = "Incoming webhook receivers for GitHub and GitLab."),
        (name = "System", description = "Daemon runtime and metrics."),
        (name = "Testers", description = "Getting builds to testers: latest-build install links, tester groups, sends, installs, feedback, device registration and browser push."),
        (name = "Scoped Download Tokens", description = "Time-limited share tokens and token-authorized artifact delivery."),
    ),
    modifiers(&BearerAuth),
)]
struct ApiDoc;

struct BearerAuth;

impl Modify for BearerAuth {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        openapi
            .components
            .get_or_insert_with(Default::default)
            .add_security_scheme(
                "bearer_auth",
                SecurityScheme::Http(Http::new(HttpAuthScheme::Bearer)),
            );
    }
}

fn main() {
    let spec = ApiDoc::openapi()
        .to_pretty_json()
        .expect("failed to serialize OpenAPI spec");
    println!("{spec}");
}

// Utoipa attaches operation metadata to functions. These functions describe
// the public contract only; the runtime handlers remain in `oored`.

#[allow(dead_code)]
mod operations {
    use oore_contract::*;

    #[derive(utoipa::ToSchema)]
    pub(super) struct ReadinessResponse {
        pub ok: bool,
        pub database: bool,
        pub migrations: bool,
        pub encryption: bool,
        /// Installed release version from the install root's `VERSION` file.
        pub version: String,
        /// Version of the running `oored` binary.
        pub package_version: String,
    }

    // ── Health ──

    /// Health check
    ///
    /// Returns daemon build metadata when the daemon is running.
    #[utoipa::path(get, path = "/healthz", tag = "Health",
        responses((status = 200, description = "Daemon is healthy", body = HealthResponse))
    )]
    pub(super) fn healthz() {}

    /// Readiness check
    ///
    /// Reports whether the database, migrations, and runtime encryption key are
    /// ready to serve requests.
    #[utoipa::path(get, path = "/readyz", tag = "Health",
        responses(
            (status = 200, description = "Daemon dependencies are ready", body = ReadinessResponse),
            (status = 503, description = "One or more daemon dependencies are unavailable", body = ReadinessResponse),
        )
    )]
    pub(super) fn readyz() {}

    // ── System ──

    /// Get Prometheus metrics
    ///
    /// Returns the daemon's Prometheus exposition payload without session
    /// authentication.
    #[utoipa::path(get, path = "/metrics", tag = "System",
        responses(
            (status = 200, description = "Prometheus metrics", body = String, content_type = "text/plain"),
        )
    )]
    pub(super) fn metrics() {}

    // ── Setup ──

    /// Get setup status
    ///
    /// Returns the current setup state and instance ID. This endpoint is
    /// always public and contains no sensitive information.
    #[utoipa::path(get, path = "/v1/public/setup-status", tag = "Setup",
        responses(
            (status = 200, description = "Current setup status", body = SetupStatus),
            (status = 500, description = "Internal error", body = ApiError),
        )
    )]
    pub(super) fn get_setup_status() {}

    /// Get this daemon's OpenAPI spec
    ///
    /// The API contract this daemon was built from, so tools read the
    /// operations of the version they talk to. No sign-in needed.
    #[utoipa::path(get, path = "/v1/openapi.json", tag = "Health",
        responses(
            (status = 200, description = "OpenAPI 3.1 document", body = Object),
        )
    )]
    pub(super) fn get_openapi_spec() {}

    /// Get instance details for tools
    ///
    /// Setup state, sign-in mode and the optional API features this daemon
    /// has, such as `diagnosis`, `log_filters`, `build_wait`, `idempotency`,
    /// `event_replay` and `mcp` (present while the MCP server is on). `features` grows
    /// without a spec change; ignore strings you do not know. `version` and
    /// `channel` are only sent to a signed-in caller. No sign-in needed.
    #[utoipa::path(get, path = "/v1/meta", tag = "Health",
        security((), ("bearer_auth" = [])),
        responses(
            (status = 200, description = "Instance details", body = InstanceMeta),
            (status = 500, description = "Internal error", body = ApiError),
        )
    )]
    pub(super) fn get_instance_meta() {}

    /// Exchange a frontend pairing code
    ///
    /// Exchanges a short-lived, single-use code created by `oore frontend invite`
    /// for the backend trusted-proxy proof and configured identity header. This
    /// endpoint accepts requests only from configured trusted-proxy peer CIDRs.
    #[utoipa::path(post, path = "/v1/frontend/pair", tag = "Setup",
        request_body = FrontendPairRequest,
        responses(
            (status = 200, description = "Frontend paired with backend", body = FrontendPairResponse),
            (status = 401, description = "Invalid, expired, or consumed pairing code", body = ApiError),
            (status = 403, description = "Request peer is not allowlisted", body = ApiError),
            (status = 409, description = "Backend setup or trusted proxy configuration is incomplete", body = ApiError),
            (status = 500, description = "Internal error", body = ApiError),
        )
    )]
    pub(super) fn frontend_pair() {}

    /// Verify bootstrap token
    ///
    /// Exchanges a one-time bootstrap token (generated by the CLI) for a
    /// setup session token. Rate-limited: 5 failed attempts per token hash
    /// triggers lockout.
    #[utoipa::path(post, path = "/v1/setup/bootstrap-token/verify", tag = "Setup",
        request_body = BootstrapTokenVerifyRequest,
        responses(
            (status = 200, description = "Token verified, session created", body = BootstrapTokenVerifyResponse),
            (status = 401, description = "Invalid token", body = ApiError),
            (status = 409, description = "Setup already complete", body = ApiError),
            (status = 410, description = "Token expired or consumed", body = ApiError),
            (status = 429, description = "Too many failed attempts", body = ApiError),
        )
    )]
    pub(super) fn verify_bootstrap_token() {}

    /// Persist setup mode preferences
    ///
    /// Stores setup-time runtime mode and remote auth mode before owner creation.
    #[utoipa::path(post, path = "/v1/setup/preferences", tag = "Setup",
        request_body = SetupPreferencesRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Setup preferences saved", body = SetupPreferencesResponse),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 409, description = "Setup already complete or owner already created", body = ApiError),
        )
    )]
    pub(super) fn setup_preferences() {}

    /// Configure OIDC provider
    ///
    /// Performs OIDC discovery on the provided issuer URL and stores the
    /// provider configuration. Requires a valid setup session.
    #[utoipa::path(post, path = "/v1/setup/oidc/configure", tag = "Setup",
        request_body = OidcConfigureRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "OIDC provider configured", body = OidcConfigureResponse),
            (status = 400, description = "Invalid input or discovery failed", body = ApiError),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 409, description = "Invalid state or already configured", body = ApiError),
        )
    )]
    pub(super) fn configure_oidc() {}

    /// Configure trusted proxy auth during setup
    ///
    /// Upserts trusted proxy settings for remote trusted-proxy mode, including
    /// the expected initial owner email.
    #[utoipa::path(post, path = "/v1/setup/trusted-proxy/configure", tag = "Setup",
        request_body = SetupTrustedProxyConfigureRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Trusted proxy setup configured", body = SetupTrustedProxyConfigureResponse),
            (status = 400, description = "Invalid owner/header/CIDR/secret input", body = ApiError),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 403, description = "Not in remote trusted-proxy mode", body = ApiError),
            (status = 409, description = "Setup already complete or owner already created", body = ApiError),
        )
    )]
    pub(super) fn setup_trusted_proxy_configure() {}

    /// Start owner OIDC flow
    ///
    /// Initiates the OIDC authorization code flow to create the instance owner.
    /// Returns an authorization URL for the frontend to redirect to.
    #[utoipa::path(post, path = "/v1/setup/owner/start-oidc", tag = "Setup",
        request_body = SetupOidcStartRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Authorization URL generated", body = SetupOidcStartResponse),
            (status = 400, description = "Invalid redirect URI", body = ApiError),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 409, description = "Invalid state", body = ApiError),
            (status = 429, description = "Too many pending auth requests", body = ApiError),
        )
    )]
    pub(super) fn setup_oidc_start() {}

    /// Verify owner OIDC callback
    ///
    /// Completes the setup OIDC flow by exchanging the authorization code
    /// for tokens and creating the owner account.
    #[utoipa::path(post, path = "/v1/setup/owner/verify-oidc", tag = "Setup",
        request_body = SetupOidcVerifyRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Owner created", body = SetupOidcVerifyResponse),
            (status = 400, description = "Invalid state or expired auth", body = ApiError),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 409, description = "Invalid state", body = ApiError),
        )
    )]
    pub(super) fn setup_oidc_verify() {}

    /// Claim owner identity from trusted proxy headers
    ///
    /// Creates the owner record from trusted proxy identity headers after the
    /// proxy-authenticated email matches the configured setup owner email.
    #[utoipa::path(post, path = "/v1/setup/owner/claim-trusted-proxy", tag = "Setup",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Owner created from trusted proxy identity", body = SetupTrustedProxyClaimOwnerResponse),
            (status = 401, description = "Invalid setup session or missing/invalid identity header", body = ApiError),
            (status = 403, description = "Not in trusted-proxy mode, untrusted proxy peer, or owner email mismatch", body = ApiError),
            (status = 409, description = "Invalid setup state", body = ApiError),
        )
    )]
    pub(super) fn setup_owner_claim_trusted_proxy() {}

    /// Create local owner (local mode)
    ///
    /// Creates the setup owner without OIDC when runtime mode is `local`.
    #[utoipa::path(post, path = "/v1/setup/local-owner/create", tag = "Setup",
        request_body = SetupLocalOwnerCreateRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Owner created", body = SetupLocalOwnerCreateResponse),
            (status = 400, description = "Invalid owner email", body = ApiError),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 403, description = "Remote mode enabled", body = ApiError),
            (status = 409, description = "Invalid setup state", body = ApiError),
        )
    )]
    pub(super) fn setup_local_owner_create() {}

    /// Complete setup
    ///
    /// Finalises the setup flow, transitions state to `ready`, inserts the
    /// owner into the users table, and clears the setup session.
    #[utoipa::path(post, path = "/v1/setup/complete", tag = "Setup",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Setup complete", body = SetupCompleteResponse),
            (status = 401, description = "Invalid setup session", body = ApiError),
            (status = 409, description = "Invalid state", body = ApiError),
        )
    )]
    pub(super) fn complete_setup() {}

    /// Get setup summary
    ///
    /// Returns a summary of current setup configuration. Requires a valid
    /// setup session.
    #[utoipa::path(get, path = "/v1/setup/summary", tag = "Setup",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Setup summary", body = SetupSummaryResponse),
            (status = 401, description = "Invalid setup session", body = ApiError),
        )
    )]
    pub(super) fn get_setup_summary() {}

    // ── Auth ──

    /// Start OIDC login
    ///
    /// Initiates the OIDC authorization code flow for user login.
    /// Only available after setup is complete.
    #[utoipa::path(get, path = "/v1/auth/oidc/start", tag = "Auth",
        params(
            ("redirect_uri" = String, Query, description = "Frontend callback URL"),
        ),
        responses(
            (status = 200, description = "Authorization URL generated", body = OidcStartResponse),
            (status = 400, description = "Invalid redirect URI", body = ApiError),
            (status = 409, description = "Setup not complete", body = ApiError),
        )
    )]
    pub(super) fn oidc_start() {}

    /// OIDC callback
    ///
    /// Exchanges the authorization code for tokens and creates a session.
    #[utoipa::path(post, path = "/v1/auth/oidc/callback", tag = "Auth",
        request_body(content = inline(OidcCallbackParams), description = "Authorization code and state from OIDC provider"),
        responses(
            (status = 200, description = "Session created", body = OidcCallbackResponse),
            (status = 400, description = "Invalid state or code", body = ApiError),
            (status = 403, description = "User not authorized", body = ApiError),
        )
    )]
    pub(super) fn oidc_callback() {}

    #[derive(serde::Deserialize, utoipa::ToSchema)]
    pub(super) struct OidcCallbackParams {
        pub code: String,
        pub state: String,
    }

    /// Local login and recovery
    ///
    /// In Local Only mode, creates a loopback local session and may auto-finalize
    /// first-run owner bootstrap. In Ready External Access mode, every request
    /// requires a short-lived, single-use recovery capability minted by the
    /// local `oore recovery` command over the daemon's Unix management socket.
    /// TCP loopback and forwarding headers do not grant recovery authority.
    #[utoipa::path(post, path = "/v1/auth/local/login", tag = "Auth",
        request_body = LocalLoginRequest,
        responses(
            (status = 200, description = "Session created", body = LocalLoginResponse),
            (status = 400, description = "Email required or invalid input", body = ApiError),
            (status = 403, description = "Blocked by mode policy, source policy, or missing/invalid recovery capability", body = ApiError),
        )
    )]
    pub(super) fn local_login() {}

    /// Trusted proxy login
    ///
    /// Creates a session from trusted proxy identity headers when remote auth
    /// mode is configured to trusted proxy.
    #[utoipa::path(post, path = "/v1/auth/trusted-proxy/login", tag = "Auth",
        responses(
            (status = 200, description = "Session created", body = LocalLoginResponse),
            (status = 401, description = "Identity header missing or invalid", body = ApiError),
            (status = 403, description = "Untrusted peer, disabled user, or user missing", body = ApiError),
            (status = 409, description = "Setup incomplete", body = ApiError),
        )
    )]
    pub(super) fn trusted_proxy_login() {}

    /// Logout
    ///
    /// Invalidates the current session.
    #[utoipa::path(post, path = "/v1/auth/logout", tag = "Auth",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Logged out", body = LogoutResponse),
        )
    )]
    pub(super) fn logout() {}

    /// Start sign-in from another device
    ///
    /// Starts the device flow `oore login` uses on a machine without a
    /// browser session. Show `user_code` and `verification_url` to the
    /// person, then poll `POST /v1/auth/device/token` every `interval`
    /// seconds. No sign-in needed. Rate limited per address.
    #[utoipa::path(post, path = "/v1/auth/device/start", tag = "Auth",
        request_body = StartDeviceLoginRequest,
        responses(
            (status = 200, description = "Codes issued", body = StartDeviceLoginResponse),
            (status = 409, description = "Setup is not complete", body = ApiError),
            (status = 429, description = "Too many sign-in requests", body = ApiError),
        )
    )]
    pub(super) fn start_device_login() {}

    /// Poll sign-in from another device
    ///
    /// Answers 400 with code `authorization_pending` until a person approves
    /// the code, `slow_down` when polled faster than `interval`,
    /// `access_denied` when the person denied it and `expired_token` when the
    /// code expired or was already used. After approval, the first poll
    /// answers the new API token, once. No sign-in needed.
    #[utoipa::path(post, path = "/v1/auth/device/token", tag = "Auth",
        request_body = DeviceLoginTokenRequest,
        responses(
            (status = 200, description = "Approved: the new API token, shown once", body = CreateApiTokenResponse),
            (status = 400, description = "authorization_pending, slow_down, access_denied, expired_token or invalid_device_code", body = ApiError),
            (status = 429, description = "Too many polls from this address", body = ApiError),
        )
    )]
    pub(super) fn poll_device_login() {}

    /// Get a device sign-in request
    ///
    /// Looks up a device sign-in request by the code the device shows, for
    /// the approval page. Needs a browser session, not an API token.
    #[utoipa::path(get, path = "/v1/auth/device/requests/{user_code}", tag = "Auth",
        params(("user_code" = String, Path, description = "Code the device shows, with or without the dash")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "The request", body = DeviceLoginRequestSummary),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Signed in with an API token, or not allowed to create tokens", body = ApiError),
            (status = 404, description = "No such code", body = ApiError),
        )
    )]
    pub(super) fn get_device_login() {}

    /// Approve a device sign-in request
    ///
    /// Gives the device an API token of yours with the abilities, apps and
    /// expiry chosen here, never more than your own. The device receives it
    /// on its next poll. Needs a browser session, not an API token.
    #[utoipa::path(post, path = "/v1/auth/device/requests/{user_code}/approve", tag = "Auth",
        params(("user_code" = String, Path, description = "Code the device shows, with or without the dash")),
        request_body = ApproveDeviceLoginRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Approved", body = DeviceLoginRequestSummary),
            (status = 400, description = "Invalid abilities, apps or expiry", body = ApiError),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Signed in with an API token, or asking for more than you have", body = ApiError),
            (status = 404, description = "No such code", body = ApiError),
            (status = 409, description = "Already approved, denied or expired", body = ApiError),
        )
    )]
    pub(super) fn approve_device_login() {}

    /// Deny a device sign-in request
    ///
    /// The device's next poll answers `access_denied`. Needs a browser
    /// session, not an API token.
    #[utoipa::path(post, path = "/v1/auth/device/requests/{user_code}/deny", tag = "Auth",
        params(("user_code" = String, Path, description = "Code the device shows, with or without the dash")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Denied", body = DeviceLoginRequestSummary),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Signed in with an API token", body = ApiError),
            (status = 404, description = "No such code", body = ApiError),
            (status = 409, description = "Already approved, denied or expired", body = ApiError),
        )
    )]
    pub(super) fn deny_device_login() {}

    /// Get a chat client's request to connect
    ///
    /// Looks up a request a chat client made through OAuth to connect to
    /// the MCP server, for the consent page. `request` comes from the
    /// consent page link. Needs a browser session, not an API token, and
    /// MCP turned on.
    #[utoipa::path(get, path = "/v1/mcp/oauth/requests/{request}", tag = "Auth",
        params(("request" = String, Path, description = "Request id from the consent page link")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "The request", body = McpOAuthRequestSummary),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Signed in with an API token, or not allowed to create tokens", body = ApiError),
            (status = 404, description = "No such request, or MCP is off", body = ApiError),
        )
    )]
    pub(super) fn get_mcp_oauth_request() {}

    /// Approve a chat client's request to connect
    ///
    /// Gives the client a single-use authorization code, which it trades
    /// for an API token of yours with the abilities, apps and expiry chosen
    /// here, never more than your own. Send the browser to `redirect_to`.
    /// Needs a browser session, not an API token.
    #[utoipa::path(post, path = "/v1/mcp/oauth/requests/{request}/approve", tag = "Auth",
        params(("request" = String, Path, description = "Request id from the consent page link")),
        request_body = ApproveMcpOAuthRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Approved", body = McpOAuthDecision),
            (status = 400, description = "Invalid abilities, apps or expiry", body = ApiError),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Signed in with an API token, or asking for more than you have", body = ApiError),
            (status = 404, description = "No such request, or MCP is off", body = ApiError),
            (status = 409, description = "Already approved, denied or expired", body = ApiError),
        )
    )]
    pub(super) fn approve_mcp_oauth_request() {}

    /// Deny a chat client's request to connect
    ///
    /// Send the browser to `redirect_to`, which tells the client
    /// `access_denied`. Needs a browser session, not an API token.
    #[utoipa::path(post, path = "/v1/mcp/oauth/requests/{request}/deny", tag = "Auth",
        params(("request" = String, Path, description = "Request id from the consent page link")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Denied", body = McpOAuthDecision),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Signed in with an API token", body = ApiError),
            (status = 404, description = "No such request, or MCP is off", body = ApiError),
            (status = 409, description = "Already approved, denied or expired", body = ApiError),
        )
    )]
    pub(super) fn deny_mcp_oauth_request() {}

    // ── Runtime updates ──

    /// Get backend update state
    ///
    /// Reports whether the backend is managed by the supported macOS launchd
    /// service and whether an update is currently running. Requires owner role.
    #[utoipa::path(get, path = "/v1/system/update", tag = "System",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Backend update state", body = RuntimeUpdateStatus),
            (status = 401, description = "Not authenticated", body = ApiError),
            (status = 403, description = "Owner role required", body = ApiError),
        )
    )]
    pub(super) fn get_runtime_update_status() {}

    /// Start a backend update
    ///
    /// Runs the installed updater and hands restart control to the managed
    /// macOS launchd service. Requires owner role.
    #[utoipa::path(post, path = "/v1/system/update", tag = "System",
        security(("bearer_auth" = [])),
        responses(
            (status = 202, description = "Backend update started", body = RuntimeUpdateStatus),
            (status = 401, description = "Not authenticated", body = ApiError),
            (status = 403, description = "Owner role required", body = ApiError),
            (status = 409, description = "Managed updater unavailable or already running", body = ApiError),
        )
    )]
    pub(super) fn start_runtime_update() {}

    /// Check whether a one-click backend update can start
    ///
    /// Runs the named preflight checks for the managed macOS update
    /// supervisor, each with a fix hint. Results are cached for 30 seconds.
    /// Requires owner role.
    #[utoipa::path(get, path = "/v1/system/update/preflight", tag = "System",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Backend update preflight checks", body = RuntimeUpdatePreflight),
            (status = 401, description = "Not authenticated", body = ApiError),
            (status = 403, description = "Owner role required", body = ApiError),
        )
    )]
    pub(super) fn get_runtime_update_preflight() {}

    // ── Users ──

    /// Get current user
    ///
    /// Returns the profile of the currently authenticated user.
    #[utoipa::path(get, path = "/v1/users/me", tag = "Users",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "User profile", body = UserProfileResponse),
            (status = 401, description = "Not authenticated", body = ApiError),
        )
    )]
    pub(super) fn get_me() {}

    /// List users
    ///
    /// Returns all users. Requires `owner` or `admin` role.
    #[utoipa::path(get, path = "/v1/users", tag = "Users",
        params(
            ("q" = Option<String>, Query, description = "Search users"),
            ("sort" = Option<String>, Query, description = "Sort field"),
            ("direction" = Option<String>, Query, description = "Sort direction"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
            ("kind" = Option<UserKind>, Query, description = "Only people, or only service accounts"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "User list", body = ListUsersResponse),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn list_users() {}

    /// Invite user
    ///
    /// Creates a new user with `invited` status. Requires `owner` or `admin` role.
    #[utoipa::path(post, path = "/v1/users/invite", tag = "Users",
        request_body = InviteUserRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "User invited", body = InviteUserResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 409, description = "User already exists", body = ApiError),
        )
    )]
    pub(super) fn invite_user() {}

    /// Create service account
    ///
    /// Creates a service account: an account that cannot sign in, owns API
    /// tokens and has a role and app memberships like a person. Change its
    /// role, disable or re-enable it with the user endpoints. Disabling it
    /// revokes all its tokens. Requires `owner` or `admin`; only the owner
    /// can make an admin.
    #[utoipa::path(post, path = "/v1/service-accounts", tag = "Users",
        request_body = CreateServiceAccountRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Service account created", body = CreateServiceAccountResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 409, description = "A service account with this name exists", body = ApiError),
        )
    )]
    pub(super) fn create_service_account() {}

    /// Update user role
    ///
    /// Changes a user's role. Requires `owner` or `admin` role.
    #[utoipa::path(patch, path = "/v1/users/{user_id}/role", tag = "Users",
        params(("user_id" = String, Path, description = "User ID")),
        request_body = UpdateUserRoleRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Role updated", body = UpdateUserRoleResponse),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 404, description = "User not found", body = ApiError),
        )
    )]
    pub(super) fn update_user_role() {}

    /// Delete user
    ///
    /// Soft-deletes a user. Requires `owner` or `admin` role.
    #[utoipa::path(delete, path = "/v1/users/{user_id}", tag = "Users",
        params(("user_id" = String, Path, description = "User ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "User deleted", body = OkResponse),
            (status = 400, description = "Cannot delete the current user", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 404, description = "User not found", body = ApiError),
        )
    )]
    pub(super) fn delete_user() {}

    /// Re-enable user
    ///
    /// Re-enables a previously disabled user.
    #[utoipa::path(post, path = "/v1/users/{user_id}/enable", tag = "Users",
        params(("user_id" = String, Path, description = "User ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "User re-enabled", body = ReEnableUserResponse),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 404, description = "User not found", body = ApiError),
        )
    )]
    pub(super) fn re_enable_user() {}

    // ── Instance Settings ──

    /// Get artifact storage settings
    #[utoipa::path(get, path = "/v1/settings/artifact-storage", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Current storage settings", body = ArtifactStorageSettingsResponse),
        )
    )]
    pub(super) fn get_artifact_storage_settings() {}

    /// Update artifact storage settings
    ///
    /// Configure the storage backend for build artifacts (local, S3, or R2).
    #[utoipa::path(put, path = "/v1/settings/artifact-storage", tag = "Instance Settings",
        request_body = UpdateArtifactStorageSettingsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Storage settings updated", body = ArtifactStorageSettingsResponse),
            (status = 400, description = "Invalid configuration", body = ApiError),
        )
    )]
    pub(super) fn update_artifact_storage_settings() {}

    /// Get AI settings
    ///
    /// Whether failed builds can be explained by a language model, the
    /// provider and model, and whether a key is stored. Never returns the key.
    #[utoipa::path(get, path = "/v1/settings/ai", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "AI settings", body = AiSettings),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn get_ai_settings() {}

    /// Update AI settings
    ///
    /// Owner only, since turning it on sends build log excerpts to the
    /// provider. Absent fields keep their value; an empty `api_key` removes
    /// the stored key.
    #[utoipa::path(put, path = "/v1/settings/ai", tag = "Instance Settings",
        request_body = UpdateAiSettingsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "AI settings updated", body = AiSettings),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Owner only", body = ApiError),
        )
    )]
    pub(super) fn update_ai_settings() {}

    /// Test AI settings
    ///
    /// Makes one short call to the configured provider and reports whether
    /// it answered. Works while the feature is off, so the key can be checked
    /// before turning it on.
    #[utoipa::path(post, path = "/v1/settings/ai/test", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Test result; `ok` false with `code` when the provider failed", body = AiSettingsTestResponse),
            (status = 400, description = "Not configured", body = ApiError),
            (status = 403, description = "Owner only", body = ApiError),
        )
    )]
    pub(super) fn test_ai_settings() {}

    /// Get instance preferences
    #[utoipa::path(get, path = "/v1/settings/preferences", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Current preferences", body = InstancePreferencesResponse),
        )
    )]
    pub(super) fn get_instance_preferences() {}

    /// Update instance preferences
    ///
    /// Update instance-wide preferences (e.g. key storage mode).
    #[utoipa::path(put, path = "/v1/settings/preferences", tag = "Instance Settings",
        request_body = UpdateInstancePreferencesRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Preferences updated", body = InstancePreferencesResponse),
            (status = 400, description = "External Access preflight failed or unsupported values", body = ApiError),
            (status = 403, description = "Owner-only mode change attempted by non-owner", body = ApiError),
        )
    )]
    pub(super) fn update_instance_preferences() {}

    /// Get External Access network settings
    ///
    /// Returns effective public URL and allowed frontend origins used by External Access checks.
    #[utoipa::path(get, path = "/v1/settings/external-access/network", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "External Access network settings", body = ExternalAccessNetworkSettingsResponse),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn get_external_access_network_settings() {}

    /// Update External Access network settings
    ///
    /// Owner-only update for public URL and allowed frontend origins.
    #[utoipa::path(put, path = "/v1/settings/external-access/network", tag = "Instance Settings",
        request_body = UpdateExternalAccessNetworkSettingsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "External Access network settings updated", body = ExternalAccessNetworkSettingsResponse),
            (status = 400, description = "Invalid configuration", body = ApiError),
            (status = 403, description = "Owner-only or loopback-only restriction violated", body = ApiError),
        )
    )]
    pub(super) fn update_external_access_network_settings() {}

    /// Get trusted proxy runtime settings
    #[utoipa::path(get, path = "/v1/settings/external-access/trusted-proxy", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Trusted proxy settings", body = TrustedProxySettingsResponse),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn get_external_access_trusted_proxy_settings() {}

    /// Update trusted proxy runtime settings
    #[utoipa::path(put, path = "/v1/settings/external-access/trusted-proxy", tag = "Instance Settings",
        request_body = UpdateTrustedProxySettingsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Trusted proxy settings updated", body = TrustedProxySettingsResponse),
            (status = 400, description = "Invalid header/CIDR/secret input", body = ApiError),
            (status = 403, description = "Owner-only or loopback-only restriction violated", body = ApiError),
        )
    )]
    pub(super) fn update_external_access_trusted_proxy_settings() {}

    /// Get External Access preflight readiness
    ///
    /// Returns check-by-check readiness required before enabling External Access (`runtime_mode=remote`).
    #[utoipa::path(get, path = "/v1/settings/external-access/preflight", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "External Access preflight result", body = ExternalAccessPreflightResponse),
        )
    )]
    pub(super) fn get_external_access_preflight() {}

    /// Get current OIDC configuration for External Access
    ///
    /// Returns the current runtime OIDC provider configuration (issuer, client ID,
    /// discovered endpoints). Never exposes the client secret.
    #[utoipa::path(get, path = "/v1/settings/external-access/oidc", tag = "Instance Settings",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Current OIDC configuration", body = GetExternalAccessOidcResponse),
            (status = 404, description = "OIDC not configured", body = ApiError),
            (status = 409, description = "Setup not ready", body = ApiError),
        )
    )]
    pub(super) fn get_external_access_oidc() {}

    /// Configure OIDC for External Access
    ///
    /// Owner-only endpoint to configure runtime OIDC after setup is complete.
    /// Performs provider discovery and stores issuer/client settings.
    #[utoipa::path(put, path = "/v1/settings/external-access/oidc", tag = "Instance Settings",
        request_body = ConfigureExternalAccessOidcRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "OIDC configured for External Access", body = ConfigureExternalAccessOidcResponse),
            (status = 400, description = "Invalid input or OIDC discovery failure", body = ApiError),
            (status = 403, description = "Owner-only operation", body = ApiError),
            (status = 409, description = "Setup state does not allow runtime OIDC configuration", body = ApiError),
        )
    )]
    pub(super) fn configure_external_access_oidc() {}

    /// Test OIDC provider connection
    ///
    /// Owner-only endpoint to test OIDC provider discovery without committing changes.
    /// Validates that the issuer URL is reachable and returns discovered endpoints.
    #[utoipa::path(post, path = "/v1/settings/external-access/oidc/test-connection", tag = "Instance Settings",
        request_body = TestOidcConnectionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Connection test succeeded", body = TestOidcConnectionResponse),
            (status = 400, description = "Invalid input or OIDC discovery failure", body = ApiError),
            (status = 403, description = "Owner-only operation", body = ApiError),
        )
    )]
    pub(super) fn test_oidc_connection() {}

    // ── Retention Policy ──

    /// Get global retention policy
    #[utoipa::path(get, path = "/v1/settings/retention", tag = "Retention Policy",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Current retention policy", body = RetentionPolicyResponse),
        )
    )]
    pub(super) fn get_retention_policy() {}

    /// Update global retention policy
    #[utoipa::path(put, path = "/v1/settings/retention", tag = "Retention Policy",
        request_body = UpdateRetentionPolicyRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Policy updated", body = RetentionPolicyResponse),
        )
    )]
    pub(super) fn update_retention_policy() {}

    /// Get last cleanup summary
    #[utoipa::path(get, path = "/v1/settings/retention/last-cleanup", tag = "Retention Policy",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Last cleanup summary", body = RetentionCleanupSummaryResponse),
        )
    )]
    pub(super) fn get_retention_last_cleanup() {}

    /// Get project retention (effective policy merged with overrides)
    #[utoipa::path(get, path = "/v1/projects/{project_id}/retention", tag = "Retention Policy",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Effective project retention", body = EffectiveProjectRetentionResponse),
        )
    )]
    pub(super) fn get_project_retention() {}

    /// Update project retention override
    #[utoipa::path(put, path = "/v1/projects/{project_id}/retention", tag = "Retention Policy",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = UpdateProjectRetentionOverrideRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Override updated", body = EffectiveProjectRetentionResponse),
        )
    )]
    pub(super) fn update_project_retention() {}

    /// Delete project retention override (revert to global)
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/retention", tag = "Retention Policy",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Override removed", body = EffectiveProjectRetentionResponse),
        )
    )]
    pub(super) fn delete_project_retention() {}

    // ── Integrations ──

    /// List integrations
    ///
    /// Returns all SCM integrations, optionally filtered by provider.
    #[utoipa::path(get, path = "/v1/integrations", tag = "Integrations",
        params(
            ("provider" = Option<String>, Query, description = "Filter by SCM provider (github, gitlab)"),
            ("q" = Option<String>, Query, description = "Search integrations"),
            ("sort" = Option<String>, Query, description = "Sort field"),
            ("direction" = Option<String>, Query, description = "Sort direction"),
            ("limit" = Option<i64>, Query, description = "Page size (default 20)"),
            ("offset" = Option<i64>, Query, description = "Page offset (default 0)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Integration list", body = ListIntegrationsResponse),
        )
    )]
    pub(super) fn list_integrations() {}

    /// Get integration detail
    #[utoipa::path(get, path = "/v1/integrations/{id}", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Integration detail", body = IntegrationDetailResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_integration() {}

    /// Delete integration
    #[utoipa::path(delete, path = "/v1/integrations/{id}", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Integration deleted", body = OkResponse),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Integration has active builds", body = ApiError),
        )
    )]
    pub(super) fn delete_integration() {}

    /// List durable operator incidents for the current source manager
    #[utoipa::path(get, path = "/v1/operator-incidents", tag = "Integrations",
        params(
            ("status" = Option<String>, Query, description = "Filter by open or resolved status"),
            ("resource_id" = Option<String>, Query, description = "Filter by affected resource ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Operator incident list", body = ListOperatorIncidentsResponse),
            (status = 403, description = "Manage Sources permission required", body = ApiError),
        )
    )]
    pub(super) fn list_operator_incidents() {}

    /// Mark one targeted operator incident notification as read
    #[utoipa::path(post, path = "/v1/operator-incidents/{id}/read", tag = "Integrations",
        params(("id" = String, Path, description = "Incident ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated operator incident", body = OperatorIncident),
            (status = 404, description = "Notification not found", body = ApiError),
        )
    )]
    pub(super) fn mark_operator_incident_read() {}

    /// List integration repositories
    #[utoipa::path(get, path = "/v1/integrations/{id}/repositories", tag = "Integrations",
        params(
            ("id" = String, Path, description = "Integration ID"),
            ("q" = Option<String>, Query, description = "Search repositories"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Repository list", body = ListRepositoriesResponse),
        )
    )]
    pub(super) fn list_repositories() {}

    /// Search repositories across integrations
    #[utoipa::path(get, path = "/v1/integration-repositories", tag = "Integrations",
        params(
            ("q" = Option<String>, Query, description = "Search repositories"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Source repository list", body = ListSourceRepositoriesResponse),
        )
    )]
    pub(super) fn list_source_repositories() {}

    /// Fetch a private GitLab repository avatar through Oore
    #[utoipa::path(get, path = "/v1/integration-repositories/{id}/avatar", tag = "Integrations",
        params(("id" = String, Path, description = "Integration repository ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Repository avatar image", body = BinaryPayload, content_type = "image/*"),
            (status = 404, description = "Avatar not found", body = ApiError),
            (status = 502, description = "GitLab avatar unavailable", body = ApiError),
        )
    )]
    pub(super) fn repository_avatar() {}

    /// List integration installations
    #[utoipa::path(get, path = "/v1/integrations/{id}/installations", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Installation list", body = ListInstallationsResponse),
        )
    )]
    pub(super) fn list_installations() {}

    /// Sync integration installations
    ///
    /// - **GitHub**: Fetches GitHub App installations and syncs their repositories.
    /// - **GitLab**: Refreshes accessible projects for linked accounts and syncs them as repositories.
    #[utoipa::path(post, path = "/v1/integrations/{id}/installations", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        request_body = SyncInstallationsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Installations synced", body = SyncInstallationsResponse),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn sync_installations() {}

    /// Start GitHub App creation
    ///
    /// Returns a URL to navigate the browser to for GitHub App manifest creation.
    #[utoipa::path(post, path = "/v1/integrations/github/start", tag = "Integrations",
        request_body = GitHubAppStartRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "GitHub App creation URL", body = GitHubAppStartResponse),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn github_start() {}

    /// Complete GitHub App creation
    ///
    /// Finalises the GitHub App manifest flow after the redirect back from GitHub.
    #[utoipa::path(post, path = "/v1/integrations/github/complete", tag = "Integrations",
        request_body = GitHubAppCompleteRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "GitHub App created", body = GitHubAppCompleteResponse),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn github_complete() {}

    /// Open the GitHub App manifest flow
    ///
    /// Serves the browser form that creates a GitHub App. The sealed `state`
    /// query value authenticates the flow; no session bearer token is used.
    #[utoipa::path(get, path = "/v1/integrations/github/create", tag = "Integrations",
        params(
            ("state" = String, Query, description = "Sealed GitHub manifest-flow state"),
        ),
        responses(
            (status = 200, description = "GitHub App creation page", body = String, content_type = "text/html"),
            (status = 400, description = "Missing or invalid query parameters"),
        )
    )]
    pub(super) fn github_create_page() {}

    /// Complete the GitHub App manifest callback
    ///
    /// Exchanges GitHub's manifest code, stores the integration, and redirects
    /// the browser. Callback errors are rendered as HTML.
    #[utoipa::path(get, path = "/v1/integrations/github/callback", tag = "Integrations",
        params(
            ("code" = Option<String>, Query, description = "GitHub manifest conversion code"),
            ("state" = Option<String>, Query, description = "Sealed GitHub manifest-flow state"),
        ),
        responses(
            (status = 200, description = "Callback error page", body = String, content_type = "text/html"),
            (status = 303, description = "Redirect to GitHub installation or the configured frontend"),
        )
    )]
    pub(super) fn github_callback() {}

    /// Complete the GitHub App installation callback
    ///
    /// Consumes the optional sealed install-state cookie, synchronizes the
    /// installation when authorized, and serves a browser redirect page.
    #[utoipa::path(get, path = "/v1/integrations/github/installed", tag = "Integrations",
        params(
            ("installation_id" = Option<i64>, Query, description = "GitHub installation ID"),
            ("setup_action" = Option<String>, Query, description = "GitHub installation action"),
            ("Cookie" = Option<String>, Header, description = "Optional sealed oore_gh_install_state cookie"),
        ),
        responses(
            (status = 200, description = "GitHub installation completion page", body = String, content_type = "text/html"),
            (status = 400, description = "Invalid query parameters"),
        )
    )]
    pub(super) fn github_installed() {}

    /// Start GitLab integration
    ///
    /// Creates a GitLab integration with OAuth or personal token auth.
    #[utoipa::path(post, path = "/v1/integrations/gitlab/start", tag = "Integrations",
        request_body = GitLabStartRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "GitLab integration created", body = GitLabCompleteResponse),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn gitlab_start() {}

    /// Get GitLab OAuth authorization URL
    #[utoipa::path(post, path = "/v1/integrations/gitlab/authorize", tag = "Integrations",
        request_body = GitLabAuthorizeRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Authorization URL", body = GitLabAuthorizeResponse),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn gitlab_authorize() {}

    /// Complete the GitLab OAuth callback
    ///
    /// Exchanges GitLab's authorization code and redirects the browser.
    /// Callback errors are rendered as HTML.
    #[utoipa::path(get, path = "/v1/integrations/gitlab/callback", tag = "Integrations",
        params(
            ("code" = Option<String>, Query, description = "GitLab authorization code"),
            ("state" = Option<String>, Query, description = "Sealed GitLab OAuth state"),
            ("error" = Option<String>, Query, description = "GitLab OAuth error code"),
            ("error_description" = Option<String>, Query, description = "GitLab OAuth error description"),
        ),
        responses(
            (status = 200, description = "Callback error page", body = String, content_type = "text/html"),
            (status = 303, description = "Redirect to the configured frontend"),
        )
    )]
    pub(super) fn gitlab_callback() {}

    /// Check a saved GitLab personal access token
    #[utoipa::path(post, path = "/v1/integrations/{id}/gitlab-token/check", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Token status", body = GitLabCredentialStatusResponse),
            (status = 400, description = "Source does not use a personal access token", body = ApiError),
            (status = 404, description = "GitLab source not found", body = ApiError),
        )
    )]
    pub(super) fn check_gitlab_personal_token() {}

    /// Replace a saved GitLab personal access token
    #[utoipa::path(put, path = "/v1/integrations/{id}/gitlab-token", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        request_body = ReplaceGitLabTokenRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Replacement token status", body = GitLabCredentialStatusResponse),
            (status = 400, description = "Token rejected or required scopes are missing", body = ApiError),
            (status = 404, description = "GitLab source not found", body = ApiError),
            (status = 409, description = "Token belongs to another account or saved credentials are missing", body = ApiError),
            (status = 502, description = "GitLab could not validate the token", body = ApiError),
        )
    )]
    pub(super) fn replace_gitlab_personal_token() {}

    /// Generate or rotate a repository-scoped GitLab webhook token
    #[utoipa::path(post, path = "/v1/integration-repositories/{id}/gitlab-webhook-secret", tag = "Integrations",
        params(("id" = String, Path, description = "Integration repository ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "One-time webhook token", body = GitLabRepositoryWebhookSecretResponse),
            (status = 403, description = "Integration write permission or Remote mode required", body = ApiError),
            (status = 404, description = "Active GitLab repository not found", body = ApiError),
        )
    )]
    pub(super) fn rotate_gitlab_repository_webhook_secret() {}

    /// Create local git integration
    #[utoipa::path(post, path = "/v1/integrations/local-git", tag = "Integrations",
        request_body = CreateLocalGitIntegrationRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Local git integration created", body = CreateLocalGitIntegrationResponse),
            (status = 400, description = "Invalid repository path", body = ApiError),
            (status = 403, description = "Local mode required", body = ApiError),
            (status = 409, description = "Repository already connected", body = ApiError),
        )
    )]
    pub(super) fn create_local_git_integration() {}

    /// Browse local directories for local repository registration
    #[utoipa::path(get, path = "/v1/integrations/local-git/directories", tag = "Integrations",
        params(
            ("path" = Option<String>, Query, description = "Absolute directory path to browse. Defaults to the daemon user's home directory"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Directory listing", body = BrowseLocalGitDirectoriesResponse),
            (status = 400, description = "Invalid or inaccessible path", body = ApiError),
            (status = 403, description = "Local mode required", body = ApiError),
        )
    )]
    pub(super) fn browse_local_git_directories() {}

    /// List local git integrations
    #[utoipa::path(get, path = "/v1/integrations/local-git", tag = "Integrations",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Local git integration list", body = ListIntegrationsResponse),
            (status = 403, description = "Local mode required", body = ApiError),
        )
    )]
    pub(super) fn list_local_git_integrations() {}

    /// Delete local git integration
    #[utoipa::path(delete, path = "/v1/integrations/local-git/{id}", tag = "Integrations",
        params(("id" = String, Path, description = "Integration ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Deleted", body = OkResponse),
            (status = 403, description = "Local mode required", body = ApiError),
            (status = 404, description = "Integration not found", body = ApiError),
        )
    )]
    pub(super) fn delete_local_git_integration() {}

    // ── Projects ──

    /// Create project
    #[utoipa::path(post, path = "/v1/projects", tag = "Projects",
        request_body = CreateProjectRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Project created", body = CreateProjectResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn create_project() {}

    /// Create a sample Flutter app
    ///
    /// Local Only instances: runs `flutter create` in the backend's data
    /// folder, commits it to a new Git repository and adds it as an app named
    /// "Sample app", so a first build works before any code of your own.
    #[utoipa::path(post, path = "/v1/projects/sample", tag = "Projects",
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Sample app created", body = CreateProjectResponse),
            (status = 403, description = "Owner or admin role and Local Only mode required", body = ApiError),
            (status = 409, description = "Flutter or Git could not create the sample", body = ApiError),
        )
    )]
    pub(super) fn create_sample_project() {}

    /// List projects
    #[utoipa::path(get, path = "/v1/projects", tag = "Projects",
        params(
            ("limit" = Option<i64>, Query, description = "Page size (default 50)"),
            ("offset" = Option<i64>, Query, description = "Page offset (default 0)"),
            ("search" = Option<String>, Query, description = "Filter by name (case-insensitive partial match)"),
            ("integration_id" = Option<String>, Query, description = "Filter by linked integration"),
            ("sort" = Option<String>, Query, description = "Sort by activity (pinned apps, then newest build), created_at, updated_at, or name"),
            ("direction" = Option<String>, Query, description = "Sort direction: asc or desc"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Project list", body = ListProjectsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_projects() {}

    /// Get project detail
    #[utoipa::path(get, path = "/v1/projects/{project_id}", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Project detail", body = ProjectDetailResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_project() {}

    /// Update project
    #[utoipa::path(patch, path = "/v1/projects/{project_id}", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = UpdateProjectRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Project updated", body = CreateProjectResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn update_project() {}

    /// Delete project
    #[utoipa::path(delete, path = "/v1/projects/{project_id}", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Project deleted", body = OkResponse),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Project has active builds", body = ApiError),
        )
    )]
    pub(super) fn delete_project() {}

    // ── Project Members ──

    /// List project members
    #[utoipa::path(get, path = "/v1/projects/{project_id}/members", tag = "Project Members",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Member list", body = ListProjectMembersResponse),
            (status = 404, description = "Project not found", body = ApiError),
        )
    )]
    pub(super) fn list_project_members() {}

    /// List eligible project member candidates
    #[utoipa::path(get, path = "/v1/projects/{project_id}/members/candidates", tag = "Project Members",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Eligible member candidates", body = ListProjectMemberCandidatesResponse),
            (status = 403, description = "Manage Members permission required", body = ApiError),
            (status = 404, description = "Project not found", body = ApiError),
        )
    )]
    pub(super) fn list_project_member_candidates() {}

    /// Add a member to a project
    #[utoipa::path(post, path = "/v1/projects/{project_id}/members", tag = "Project Members",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = AddProjectMemberRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Member added", body = AddProjectMemberResponse),
            (status = 400, description = "Invalid user or user already has implicit access", body = ApiError),
            (status = 404, description = "Project not found", body = ApiError),
            (status = 409, description = "User is already a member", body = ApiError),
        )
    )]
    pub(super) fn add_project_member() {}

    /// Update a project member's role
    #[utoipa::path(patch, path = "/v1/projects/{project_id}/members/{user_id}", tag = "Project Members",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("user_id" = String, Path, description = "User ID"),
        ),
        request_body = UpdateProjectMemberRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Member role updated", body = UpdateProjectMemberResponse),
            (status = 404, description = "Project or member not found", body = ApiError),
        )
    )]
    pub(super) fn update_project_member() {}

    /// Remove a member from a project
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/members/{user_id}", tag = "Project Members",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("user_id" = String, Path, description = "User ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Member removed", body = RemoveProjectMemberResponse),
            (status = 404, description = "Project or member not found", body = ApiError),
        )
    )]
    pub(super) fn remove_project_member() {}

    /// Discover repository-owned workflows
    ///
    /// Reads supported Oore workflow files from the linked repository without
    /// modifying it. The response contains validated behavior but never raw YAML,
    /// environment values, or source credentials.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/repository-workflows", tag = "Pipelines",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("ref" = Option<String>, Query, description = "Branch, tag, or commit; defaults to the project branch"),
            ("path" = Option<String>, Query, description = "Additional explicit repository-relative config path"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret-free repository workflow previews", body = DiscoverRepositoryWorkflowsResponse),
            (status = 400, description = "Invalid ref or config path", body = ApiError),
            (status = 403, description = "Manage Pipelines permission required", body = ApiError),
            (status = 404, description = "Project source not found", body = ApiError),
            (status = 502, description = "Source provider request failed", body = ApiError),
        )
    )]
    pub(super) fn discover_repository_workflows() {}

    /// Detect the app in the repository
    ///
    /// Reads `pubspec.yaml`, the platform folders and Oore config files on
    /// the project's default branch through its source provider, so the web
    /// UI can propose the app's first pipelines.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/app-detection", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "What Oore found in the repository", body = ProjectAppDetection),
            (status = 403, description = "Read permission required", body = ApiError),
            (status = 404, description = "Project or project source not found", body = ApiError),
            (status = 502, description = "Source provider request failed", body = ApiError),
        )
    )]
    pub(super) fn detect_project_app() {}

    /// Pin an app
    ///
    /// Pins the app for the signed-in person: it sorts first in the app
    /// list, and its store releases reach their notifications.
    #[utoipa::path(put, path = "/v1/projects/{project_id}/favorite", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Pinned"),
            (status = 404, description = "Project not found", body = ApiError),
        )
    )]
    pub(super) fn add_project_favorite() {}

    /// Unpin an app
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/favorite", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses((status = 204, description = "Unpinned"))
    )]
    pub(super) fn remove_project_favorite() {}

    /// Get my notification preferences
    #[utoipa::path(get, path = "/v1/users/me/notification-preferences", tag = "Users",
        security(("bearer_auth" = [])),
        responses((status = 200, description = "Notification preferences", body = NotificationPreferencesResponse))
    )]
    pub(super) fn get_notification_preferences() {}

    /// Update my notification preferences
    #[utoipa::path(put, path = "/v1/users/me/notification-preferences", tag = "Users",
        request_body = NotificationPreferences,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Saved preferences", body = NotificationPreferencesResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn update_notification_preferences() {}

    /// Get my inbox
    ///
    /// Approvals I can give, my failed builds and release changes of apps I
    /// pinned, from the last 7 days.
    #[utoipa::path(get, path = "/v1/users/me/inbox", tag = "Users",
        security(("bearer_auth" = [])),
        responses((status = 200, description = "Inbox", body = InboxResponse))
    )]
    pub(super) fn get_inbox() {}

    /// Get my weekly digest
    #[utoipa::path(get, path = "/v1/users/me/digest", tag = "Users",
        security(("bearer_auth" = [])),
        responses((status = 200, description = "The last 7 days of my apps", body = WeeklyDigest))
    )]
    pub(super) fn get_weekly_digest() {}

    /// Email my weekly digest now
    #[utoipa::path(post, path = "/v1/users/me/digest/send", tag = "Users",
        security(("bearer_auth" = [])),
        responses(
            (status = 202, description = "Queued"),
            (status = 409, description = "No email channel to send through", body = ApiError),
        )
    )]
    pub(super) fn send_weekly_digest() {}

    /// List config files found in the repository
    ///
    /// Config files on the project's default branch as Oore last read them,
    /// with the pipelines that use each. Served from a cache that pushes
    /// refresh; it never calls the source provider. The first request for a
    /// project that was never read starts a read in the background.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/repository-config-files", tag = "Pipelines",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Cached repository config files", body = RepositoryConfigFilesResponse),
            (status = 403, description = "Read permission required", body = ApiError),
            (status = 404, description = "Project not found", body = ApiError),
        )
    )]
    pub(super) fn list_repository_config_files() {}

    /// Read the repository's config files now
    ///
    /// Reads the default branch through the source provider, rewrites the
    /// cache, and adds pipelines for new files when the project's
    /// `auto_add_pipelines` is on. A failed read is reported in `error`
    /// beside the files from the read before it.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/repository-config-files/refresh", tag = "Pipelines",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Refreshed repository config files", body = RepositoryConfigFilesResponse),
            (status = 403, description = "Manage Pipelines permission required", body = ApiError),
            (status = 404, description = "Project or project source not found", body = ApiError),
        )
    )]
    pub(super) fn refresh_repository_config_files() {}

    // ── Pipelines ──

    /// Create pipeline
    #[utoipa::path(post, path = "/v1/projects/{project_id}/pipelines", tag = "Pipelines",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = CreatePipelineRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Pipeline created", body = CreatePipelineResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn create_pipeline() {}

    /// List pipelines
    #[utoipa::path(get, path = "/v1/projects/{project_id}/pipelines", tag = "Pipelines",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("search" = Option<String>, Query, description = "Case-insensitive pipeline name search"),
            ("sort" = Option<String>, Query, description = "Sort by created_at or name"),
            ("direction" = Option<String>, Query, description = "Sort direction: asc or desc"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Pipeline list", body = ListPipelinesResponse),
            (status = 400, description = "Invalid sort or direction", body = ApiError),
        )
    )]
    pub(super) fn list_pipelines() {}

    /// List pipelines across apps
    ///
    /// Pipelines of every app the caller can read, ordered by app name then
    /// pipeline name, each with its app's name. Use `name` to find one
    /// pipeline without knowing its app.
    #[utoipa::path(get, path = "/v1/pipelines", tag = "Pipelines",
        params(
            ("name" = Option<String>, Query, description = "Exact pipeline name, ignoring case"),
            ("search" = Option<String>, Query, description = "Part of the pipeline name, ignoring case. At most 200 characters."),
            ("project_id" = Option<String>, Query, description = "Only this app's pipelines"),
            ("limit" = Option<i64>, Query, description = "Page size (default 50, at most 200)"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Pipelines", body = ListAllPipelinesResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_all_pipelines() {}

    /// Get pipeline detail
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}", tag = "Pipelines",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Pipeline detail", body = PipelineDetailResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_pipeline() {}

    /// List a pipeline's workflows
    ///
    /// Reads the pipeline's repository file at `ref` and lists the version 2
    /// workflows a build can name, with the platforms, triggers and store
    /// uploads of each. A missing, invalid or unreachable file is reported in
    /// `state`, not as an error.
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/workflows", tag = "Pipelines",
        params(
            ("pipeline_id" = String, Path, description = "Pipeline ID"),
            ("ref" = Option<String>, Query, description = "Branch, tag, or commit; defaults to the project default branch"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Workflows in the pipeline file", body = PipelineWorkflowsResponse),
            (status = 400, description = "Invalid ref", body = ApiError),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn list_pipeline_workflows() {}

    /// List a pipeline's workflow settings
    ///
    /// Per-workflow overrides of the pipeline's v2 file: signing identities,
    /// publishing on or off, and the approval gate.
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/workflow-settings", tag = "Pipelines",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Workflow settings", body = ListPipelineWorkflowSettingsResponse),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn list_pipeline_workflow_settings() {}

    /// Replace one workflow's settings
    ///
    /// Omitted fields are cleared, so the workflow follows its file again.
    /// Changing `approval_required` needs the Approve builds permission.
    #[utoipa::path(put, path = "/v1/pipelines/{pipeline_id}/workflow-settings/{workflow}", tag = "Pipelines",
        params(
            ("pipeline_id" = String, Path, description = "Pipeline ID"),
            ("workflow" = String, Path, description = "Workflow name in the pipeline's file"),
        ),
        request_body = UpdatePipelineWorkflowSettingsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Saved settings", body = PipelineWorkflowSettings),
            (status = 400, description = "Unknown identity or wrong kind", body = ApiError),
            (status = 403, description = "Permission required", body = ApiError),
        )
    )]
    pub(super) fn update_pipeline_workflow_settings() {}

    /// List a project's signing identities
    ///
    /// The project credential library. Key material is never returned.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/signing-identities", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Signing identities", body = ListSigningIdentitiesResponse),
        )
    )]
    pub(super) fn list_signing_identities() {}

    /// Add a signing identity
    ///
    /// An Android keystore, or an iOS distribution certificate with its
    /// provisioning profiles. A v2 file names it under `signing`.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/signing-identities", tag = "Projects",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = CreateSigningIdentityRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Identity added", body = SigningIdentityResponse),
            (status = 400, description = "Invalid material", body = ApiError),
            (status = 409, description = "Name taken", body = ApiError),
        )
    )]
    pub(super) fn create_signing_identity() {}

    /// Rename a signing identity or replace its material
    #[utoipa::path(patch, path = "/v1/projects/{project_id}/signing-identities/{identity_id}", tag = "Projects",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("identity_id" = String, Path, description = "Identity ID"),
        ),
        request_body = UpdateSigningIdentityRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Identity saved", body = SigningIdentityResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn update_signing_identity() {}

    /// Delete a signing identity
    ///
    /// Refused while a pipeline's workflow settings pick it.
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/signing-identities/{identity_id}", tag = "Projects",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("identity_id" = String, Path, description = "Identity ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Deleted", body = OkResponse),
            (status = 409, description = "In use", body = ApiError),
        )
    )]
    pub(super) fn delete_signing_identity() {}

    /// Update pipeline
    #[utoipa::path(patch, path = "/v1/pipelines/{pipeline_id}", tag = "Pipelines",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = UpdatePipelineRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Pipeline updated", body = CreatePipelineResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn update_pipeline() {}

    /// Delete pipeline
    #[utoipa::path(delete, path = "/v1/pipelines/{pipeline_id}", tag = "Pipelines",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Pipeline deleted", body = OkResponse),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Pipeline has active builds", body = ApiError),
        )
    )]
    pub(super) fn delete_pipeline() {}

    /// Validate pipeline config
    ///
    /// Validates a pipeline configuration without persisting it.
    #[utoipa::path(post, path = "/v1/pipelines/validate", tag = "Pipelines",
        request_body = ValidatePipelineRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Validation result", body = ValidatePipelineResponse),
        )
    )]
    pub(super) fn validate_pipeline() {}

    /// Plan pipeline config
    ///
    /// Resolves the steps a build would run for a `.oore.yaml` or the
    /// pipeline's form settings, with the same validation as
    /// `oore pipeline validate`. Environment values are never returned and
    /// secret references stay as written.
    #[utoipa::path(post, path = "/v1/pipelines/plan", tag = "Pipelines",
        request_body = PlanPipelineRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Plan or validation errors", body = PlanPipelineResponse),
            (status = 400, description = "Neither or both sources given, or the file is too large", body = ApiError),
        )
    )]
    pub(super) fn plan_pipeline() {}

    /// Export pipeline settings as `.oore.yaml`
    ///
    /// Writes the pipeline's form settings as a `version: 2` `.oore.yaml`,
    /// with `on` from the trigger settings and `publish` from the Publish
    /// settings where they map exactly. The file is planned before it is
    /// returned and runs what the settings run. Secret values and store
    /// credentials never appear in it; secret references stay as written.
    #[utoipa::path(post, path = "/v1/pipelines/export-yaml", tag = "Pipelines",
        request_body = ExportPipelineYamlRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "The file, or why the settings cannot be exported", body = ExportPipelineYamlResponse),
        )
    )]
    pub(super) fn export_pipeline_yaml() {}

    /// Import `.oore.yaml` into pipeline settings
    ///
    /// Reads a `version: 2` `.oore.yaml` back into the pipeline's form
    /// settings: the inverse of the export. The file is validated as
    /// `oore pipeline validate` does. Settings are returned only when the
    /// form can hold the whole file; exported again, they plan the same as
    /// the file. Everything else is listed in `unsupported`. Nothing is
    /// saved, and secret references stay as written.
    #[utoipa::path(post, path = "/v1/pipelines/import-yaml", tag = "Pipelines",
        request_body = ImportPipelineYamlRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "The form settings, or why the file cannot become them", body = ImportPipelineYamlResponse),
            (status = 400, description = "The file is too large", body = ApiError),
        )
    )]
    pub(super) fn import_pipeline_yaml() {}

    // ── Pipeline Publishing ──

    /// Get Google Play publish settings
    ///
    /// Requires project read access. Also reports whether the referenced
    /// service account secret exists in a visible scope.
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/publish/google-play", tag = "Pipeline Publishing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Google Play publish settings", body = PipelineGooglePlayPublishResponse),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn get_pipeline_google_play_publish() {}

    /// Check store readiness
    ///
    /// What would stop the pipeline's next store submission: what App Store Connect shows now (unanswered age rating questions, missing App Review contact details, another open submission) and the refusals Apple or Google gave the last time, remembered until a submission goes through. Also the pre-flight level the next build uses. Requires project read access.
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/publish/readiness", tag = "Pipeline Publishing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store readiness", body = StoreReadinessResponse),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn get_pipeline_publish_readiness() {}

    /// Update Google Play publish settings
    ///
    /// Requires the manage pipelines project permission. The service account
    /// JSON is stored separately as a secret and referenced by name.
    #[utoipa::path(put, path = "/v1/pipelines/{pipeline_id}/publish/google-play", tag = "Pipeline Publishing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = GooglePlayPublishConfig,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Saved settings", body = PipelineGooglePlayPublishResponse),
            (status = 400, description = "Invalid settings", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn update_pipeline_google_play_publish() {}

    /// Test Google Play credentials
    ///
    /// Requires the manage pipelines project permission. Exchanges the named
    /// service account key for a token, then opens and discards a Play edit
    /// for the app, so nothing changes in Play Console. A rejected key or
    /// missing Play Console access is reported with `ok: false`.
    #[utoipa::path(post, path = "/v1/pipelines/{pipeline_id}/publish/google-play/test-credentials", tag = "Pipeline Publishing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = GooglePlayCredentialsTestRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Check result", body = GooglePlayCredentialsTestResponse),
            (status = 400, description = "Invalid request", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn test_pipeline_google_play_credentials() {}

    // ── App Stores ──

    /// Get the app's store connections
    ///
    /// The Google Play and App Store Connect connections the app's pipelines upload with, and the pipelines that keep their own credentials instead. Requires project read access.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/stores", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store connections", body = ProjectStoresResponse),
            (status = 404, description = "App not found", body = ApiError),
        )
    )]
    pub(super) fn get_project_stores() {}

    /// Connect Google Play
    ///
    /// Sets the service account secret and package the app's pipelines upload with. Requires the manage pipelines project permission.
    #[utoipa::path(put, path = "/v1/projects/{project_id}/stores/google-play", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        request_body = UpdateProjectGooglePlayConnectionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store connections", body = ProjectStoresResponse),
            (status = 400, description = "Invalid secret name or package", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "App not found", body = ApiError),
        )
    )]
    pub(super) fn update_project_google_play_connection() {}

    /// Disconnect Google Play
    ///
    /// Refused while a pipeline of the app uploads to Google Play with the app's connection. Requires the manage pipelines project permission.
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/stores/google-play", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store connections", body = ProjectStoresResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "App not found", body = ApiError),
            (status = 409, description = "Pipelines upload with this connection", body = ApiError),
        )
    )]
    pub(super) fn delete_project_google_play_connection() {}

    /// Test a Google Play connection
    ///
    /// Checks the named service account key against Google Play, as the pipeline check does, without saving the settings. Requires the manage pipelines project permission.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/stores/google-play/test", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        request_body = UpdateProjectGooglePlayConnectionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Check result", body = GooglePlayCredentialsTestResponse),
            (status = 400, description = "Invalid request", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "App not found", body = ApiError),
        )
    )]
    pub(super) fn test_project_google_play_connection() {}

    /// Connect App Store Connect
    ///
    /// Sets the stored App Store Connect key and bundle ID the app's pipelines upload with. Requires the manage pipelines project permission.
    #[utoipa::path(put, path = "/v1/projects/{project_id}/stores/app-store", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        request_body = UpdateProjectAppStoreConnectionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store connections", body = ProjectStoresResponse),
            (status = 400, description = "Unknown key or invalid bundle ID", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "App not found", body = ApiError),
        )
    )]
    pub(super) fn update_project_app_store_connection() {}

    /// Disconnect App Store Connect
    ///
    /// Pipelines fall back to the key in their iOS signing settings. Requires the manage pipelines project permission.
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/stores/app-store", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store connections", body = ProjectStoresResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "App not found", body = ApiError),
        )
    )]
    pub(super) fn delete_project_app_store_connection() {}

    /// Test an App Store Connect connection
    ///
    /// Signs a token with the key and looks the bundle ID up in App Store Connect, without saving the settings. A rejected key or a missing app is reported with `ok: false`. Requires the manage pipelines project permission.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/stores/app-store/test", tag = "App Stores",
        params(("project_id" = String, Path, description = "App ID")),
        request_body = UpdateProjectAppStoreConnectionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Check result", body = AppStoreConnectionTestResponse),
            (status = 400, description = "Invalid request", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "App not found", body = ApiError),
        )
    )]
    pub(super) fn test_project_app_store_connection() {}

    // ── Store Credentials ──

    /// List shared App Store Connect keys
    ///
    /// Returns key names, IDs and how many pipelines use each. Private keys are never returned. Requires pipeline read access.
    #[utoipa::path(get, path = "/v1/app-store-connect-keys", tag = "Store Credentials",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Shared keys", body = ListAppStoreConnectKeysResponse),
            (status = 403, description = "Permission denied", body = ApiError),
        )
    )]
    pub(super) fn list_app_store_connect_keys() {}

    /// Create shared App Store Connect key
    ///
    /// Stores the `.p8` private key encrypted. Requires instance settings write access.
    #[utoipa::path(post, path = "/v1/app-store-connect-keys", tag = "Store Credentials",
        request_body = CreateAppStoreConnectKeyRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Key created", body = AppStoreConnectKeyResponse),
            (status = 400, description = "Invalid name, ID or private key", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 409, description = "A key with this name already exists", body = ApiError),
        )
    )]
    pub(super) fn create_app_store_connect_key() {}

    /// Update shared App Store Connect key
    ///
    /// Renames or replaces the key. Pipelines using it pick up the change on their next build. Requires instance settings write access.
    #[utoipa::path(put, path = "/v1/app-store-connect-keys/{id}", tag = "Store Credentials",
        params(("id" = String, Path, description = "Shared key ID")),
        request_body = UpdateAppStoreConnectKeyRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Key updated", body = AppStoreConnectKeyResponse),
            (status = 400, description = "Invalid name, ID or private key", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Key not found", body = ApiError),
            (status = 409, description = "A key with this name already exists", body = ApiError),
        )
    )]
    pub(super) fn update_app_store_connect_key() {}

    /// Delete shared App Store Connect key
    ///
    /// Refused while any pipeline uses the key. Requires instance settings write access.
    #[utoipa::path(delete, path = "/v1/app-store-connect-keys/{id}", tag = "Store Credentials",
        params(("id" = String, Path, description = "Shared key ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Key deleted", body = OkResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Key not found", body = ApiError),
            (status = 409, description = "Pipelines still use this key", body = ApiError),
        )
    )]
    pub(super) fn delete_app_store_connect_key() {}

    // ── Secrets ──

    /// List instance secrets
    ///
    /// Returns secret names and timestamps. Values are never returned. Requires instance settings read access.
    #[utoipa::path(get, path = "/v1/secrets", tag = "Secrets",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret names", body = ListSecretsResponse),
            (status = 403, description = "Permission denied", body = ApiError),
        )
    )]
    pub(super) fn list_instance_secrets() {}

    /// Create instance secret
    ///
    /// Stores an encrypted value. The response never contains it. Requires instance settings write access.
    #[utoipa::path(post, path = "/v1/secrets", tag = "Secrets",
        request_body = CreateSecretRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Secret created", body = SecretResponse),
            (status = 400, description = "Invalid name or value", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 409, description = "A secret with this name already exists in this scope", body = ApiError),
        )
    )]
    pub(super) fn create_instance_secret() {}

    /// Rotate instance secret
    ///
    /// Replaces the stored value. Requires instance settings write access.
    #[utoipa::path(put, path = "/v1/secrets/{name}", tag = "Secrets",
        params(("name" = String, Path, description = "Secret name")),
        request_body = RotateSecretRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret rotated", body = SecretResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Secret not found", body = ApiError),
        )
    )]
    pub(super) fn rotate_instance_secret() {}

    /// Delete instance secret
    #[utoipa::path(delete, path = "/v1/secrets/{name}", tag = "Secrets",
        params(("name" = String, Path, description = "Secret name"), ("force" = Option<bool>, Query, description = "Delete even when Google Play publishing uses the secret")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret deleted", body = OkResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Secret not found", body = ApiError),
            (status = 409, description = "A pipeline uses the secret as its Google Play service account", body = ApiError),
        )
    )]
    pub(super) fn delete_instance_secret() {}

    /// List project secrets
    ///
    /// Returns secret names and timestamps. Values are never returned. Requires project read access.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/secrets", tag = "Secrets",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret names", body = ListSecretsResponse),
            (status = 403, description = "Permission denied", body = ApiError),
        )
    )]
    pub(super) fn list_project_secrets() {}

    /// Create project secret
    ///
    /// Stores an encrypted value. The response never contains it. Requires the manage pipelines project permission.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/secrets", tag = "Secrets",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = CreateSecretRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Secret created", body = SecretResponse),
            (status = 400, description = "Invalid name or value", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 409, description = "A secret with this name already exists in this scope", body = ApiError),
        )
    )]
    pub(super) fn create_project_secret() {}

    /// Rotate project secret
    ///
    /// Replaces the stored value. Requires the manage pipelines project permission.
    #[utoipa::path(put, path = "/v1/projects/{project_id}/secrets/{name}", tag = "Secrets",
        params(("project_id" = String, Path, description = "Project ID"), ("name" = String, Path, description = "Secret name")),
        request_body = RotateSecretRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret rotated", body = SecretResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Secret not found", body = ApiError),
        )
    )]
    pub(super) fn rotate_project_secret() {}

    /// Delete project secret
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/secrets/{name}", tag = "Secrets",
        params(("project_id" = String, Path, description = "Project ID"), ("name" = String, Path, description = "Secret name"), ("force" = Option<bool>, Query, description = "Delete even when Google Play publishing uses the secret")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret deleted", body = OkResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Secret not found", body = ApiError),
            (status = 409, description = "A pipeline uses the secret as its Google Play service account", body = ApiError),
        )
    )]
    pub(super) fn delete_project_secret() {}

    /// List pipeline secrets
    ///
    /// Returns secret names and timestamps. Values are never returned. Requires project read access.
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/secrets", tag = "Secrets",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret names", body = ListSecretsResponse),
            (status = 403, description = "Permission denied", body = ApiError),
        )
    )]
    pub(super) fn list_pipeline_secrets() {}

    /// Create pipeline secret
    ///
    /// Stores an encrypted value. The response never contains it. Requires the manage pipelines project permission.
    #[utoipa::path(post, path = "/v1/pipelines/{pipeline_id}/secrets", tag = "Secrets",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = CreateSecretRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Secret created", body = SecretResponse),
            (status = 400, description = "Invalid name or value", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 409, description = "A secret with this name already exists in this scope", body = ApiError),
        )
    )]
    pub(super) fn create_pipeline_secret() {}

    /// Rotate pipeline secret
    ///
    /// Replaces the stored value. Requires the manage pipelines project permission.
    #[utoipa::path(put, path = "/v1/pipelines/{pipeline_id}/secrets/{name}", tag = "Secrets",
        params(("pipeline_id" = String, Path, description = "Pipeline ID"), ("name" = String, Path, description = "Secret name")),
        request_body = RotateSecretRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret rotated", body = SecretResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Secret not found", body = ApiError),
        )
    )]
    pub(super) fn rotate_pipeline_secret() {}

    /// Delete pipeline secret
    #[utoipa::path(delete, path = "/v1/pipelines/{pipeline_id}/secrets/{name}", tag = "Secrets",
        params(("pipeline_id" = String, Path, description = "Pipeline ID"), ("name" = String, Path, description = "Secret name"), ("force" = Option<bool>, Query, description = "Delete even when Google Play publishing uses the secret")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Secret deleted", body = OkResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Secret not found", body = ApiError),
            (status = 409, description = "A pipeline uses the secret as its Google Play service account", body = ApiError),
        )
    )]
    pub(super) fn delete_pipeline_secret() {}

    // ── Pipeline Signing (Android) ──

    /// Get Android signing config
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/android-signing", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Android signing profiles", body = PipelineAndroidSigningResponse),
        )
    )]
    pub(super) fn get_pipeline_android_signing() {}

    /// Update Android signing config
    ///
    /// Upload keystores and configure debug/release signing profiles.
    #[utoipa::path(put, path = "/v1/pipelines/{pipeline_id}/android-signing", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = UpdatePipelineAndroidSigningRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Signing config updated", body = PipelineAndroidSigningResponse),
        )
    )]
    pub(super) fn update_pipeline_android_signing() {}

    // ── Pipeline Signing (iOS) ──

    /// Get iOS signing config
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/ios-signing", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "iOS signing configuration", body = PipelineIosSigningResponse),
        )
    )]
    pub(super) fn get_pipeline_ios_signing() {}

    /// Update iOS signing config
    ///
    /// Upload certificates, provisioning profiles, and API credentials.
    /// Request body limit: 10 MiB.
    #[utoipa::path(put, path = "/v1/pipelines/{pipeline_id}/ios-signing", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = UpdatePipelineIosSigningRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Signing config updated", body = PipelineIosSigningResponse),
        )
    )]
    pub(super) fn update_pipeline_ios_signing() {}

    // ── Pipeline publishing (App Store) ──

    /// Get App Store publish settings
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/publish/app-store", tag = "Pipelines",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "App Store publish settings", body = PipelineAppStorePublishResponse),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn get_pipeline_app_store_publish() {}

    /// Update App Store publish settings
    ///
    /// Publishing uploads the pipeline's App Store IPA to App Store Connect with
    /// the API key from iOS signing, then sends it to TestFlight groups or an
    /// App Store version. Enabling it requires iOS signing with the `app_store`
    /// export method and an App Store Connect API key.
    #[utoipa::path(put, path = "/v1/pipelines/{pipeline_id}/publish/app-store", tag = "Pipelines",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = AppStorePublishConfig,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "App Store publish settings updated", body = PipelineAppStorePublishResponse),
            (status = 400, description = "Invalid settings", body = ApiError),
            (status = 404, description = "Pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn update_pipeline_app_store_publish() {}

    /// Sync iOS provisioning profiles
    ///
    /// Re-downloads provisioning profiles from Apple via App Store Connect API.
    #[utoipa::path(post, path = "/v1/pipelines/{pipeline_id}/ios-signing/sync", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Profiles synced", body = SyncPipelineIosSigningResponse),
        )
    )]
    pub(super) fn sync_pipeline_ios_signing() {}

    /// List registered iOS devices
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/ios-signing/devices", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Device list", body = ListPipelineIosDevicesResponse),
        )
    )]
    pub(super) fn list_pipeline_ios_devices() {}

    /// Register iOS test device
    ///
    /// Registers a device UDID and optionally triggers a provisioning profile sync.
    #[utoipa::path(post, path = "/v1/pipelines/{pipeline_id}/ios-signing/devices/register", tag = "Pipeline Signing",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = RegisterIosDeviceRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Device registered", body = RegisterIosDeviceResponse),
        )
    )]
    pub(super) fn register_pipeline_ios_device() {}

    // ── Builds ──

    /// Create build
    ///
    /// Queues a new build for the specified project.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/builds", tag = "Builds",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("project_id" = String, Path, description = "Project ID")),
        request_body = CreateBuildRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Build queued", body = CreateBuildResponse),
            (status = 400, description = "Invalid input, or a workflow the pipeline file at the build commit does not define (`invalid_workflow`)", body = ApiError),
            (status = 404, description = "Project or pipeline not found", body = ApiError),
            (status = 409, description = "Project source is not configured or resolvable, or the Google Play service account secret is missing", body = ApiError),
        )
    )]
    pub(super) fn create_build() {}

    /// Preview a Markdown changelog for a manual build.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/builds/changelog-preview", tag = "Builds",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("pipeline_id" = String, Query, description = "Pipeline ID"),
            ("branch" = Option<String>, Query, description = "Target branch"),
            ("commit_sha" = Option<String>, Query, description = "Target commit"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Generated changelog draft", body = BuildChangelogPreviewResponse),
            (status = 400, description = "Invalid revision", body = ApiError),
            (status = 404, description = "Project or pipeline not found", body = ApiError),
        )
    )]
    pub(super) fn preview_build_changelog() {}

    /// List builds
    ///
    /// Returns builds, optionally filtered by project, pipeline, status, branch, trigger, actor, or creation time, or searched with `q`.
    #[utoipa::path(get, path = "/v1/builds", tag = "Builds",
        params(
            ("limit" = Option<i64>, Query, description = "Page size (default 50)"),
            ("offset" = Option<i64>, Query, description = "Page offset (default 0)"),
            ("project_id" = Option<String>, Query, description = "Filter by project"),
            ("pipeline_id" = Option<String>, Query, description = "Filter by pipeline"),
            ("status" = Option<String>, Query, description = "Filter by one status or up to 9 comma-separated statuses"),
            ("branch" = Option<String>, Query, description = "Filter by exact branch name"),
            ("workflow" = Option<String>, Query, description = "Filter by exact .oore.yaml version 2 workflow name"),
            ("trigger" = Option<String>, Query, description = "Filter by one or more comma-separated trigger kinds: manual, api, schedule, push, pull_request, or tag_push. The last three are webhook events."),
            ("actor" = Option<String>, Query, description = "Filter by exact trigger actor (the user email for manual builds, the SCM login for webhook builds). At most 320 characters."),
            ("commit_sha" = Option<String>, Query, description = "Filter by commit: the full SHA or a prefix of at least 7 hex characters, ignoring case"),
            ("mine" = Option<bool>, Query, description = "Only builds you started or builds of apps you pinned."),
            ("created_after" = Option<i64>, Query, description = "Only builds created at or after this Unix time in seconds"),
            ("created_before" = Option<i64>, Query, description = "Only builds created before this Unix time in seconds. Must be later than created_after."),
            ("q" = Option<String>, Query, description = "Search builds, case-insensitively, by build number (with or without #), part of the branch, the start of the commit SHA, or part of the pipeline or project name. At most 200 characters."),
            ("sort" = Option<String>, Query, description = "Sort by created_at, status, project_name, pipeline_name, or branch"),
            ("direction" = Option<String>, Query, description = "Sort direction: asc or desc"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build list", body = ListBuildsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_builds() {}

    /// List build actors
    ///
    /// Distinct trigger actors on builds the caller can see, most recently active first, for the builds list's actor filter.
    #[utoipa::path(get, path = "/v1/builds/actors", tag = "Builds",
        params(
            ("project_id" = Option<String>, Query, description = "Only actors of this project's builds"),
            ("q" = Option<String>, Query, description = "Case-insensitive part of the actor. At most 200 characters."),
            ("limit" = Option<i64>, Query, description = "Maximum actors (default 50, at most 200)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build actors", body = ListBuildActorsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_build_actors() {}

    /// Get build insights
    ///
    /// Success rate, run time, queue wait, a daily trend, per-project health
    /// and the most-failing pipelines for builds the caller can see.
    #[utoipa::path(get, path = "/v1/builds/insights", tag = "Builds",
        params(
            ("days" = Option<i64>, Query, description = "Window length in days: 7 (default), 14, 30 or 90"),
            ("project_id" = Option<String>, Query, description = "Limit to one project"),
            ("utc_offset_minutes" = Option<i64>, Query, description = "Caller's UTC offset for daily buckets, -720 to 840 (default 0)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build insights", body = BuildInsightsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn get_build_insights() {}

    /// Get build trends
    ///
    /// Tests that failed and then passed on the same commit, and build steps whose median run time grew, across apps the caller can read.
    #[utoipa::path(get, path = "/v1/builds/trends", tag = "Builds",
        params(
            ("days" = Option<i64>, Query, description = "Window length in days: 7, 14, 30 (default) or 90"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build trends", body = BuildTrendsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn get_build_trends() {}

    /// Get a failed build's likely cause
    ///
    /// The log line that explains a failed build, with the likely cause and fix. No hint for a build that did not fail or whose log has no line that stands out.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/failure-hint", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Failure hint", body = BuildFailureHintResponse),
            (status = 404, description = "Build not found", body = ApiError),
        )
    )]
    pub(super) fn get_build_failure_hint() {}

    /// Diagnose a build
    ///
    /// Why a build failed, in one call: the failed step with its label and
    /// exit code, the log line that explains it with the likely cause and
    /// fix, the last lines of that step's log and the failed tests. A build
    /// that did not fail answers with `failed_step` null and empty lists.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/diagnosis", tag = "Builds",
        params(
            ("build_id" = String, Path, description = "Build ID"),
            ("tail" = Option<i64>, Query, description = "Log lines to return, 1 to 200 (default 40)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Diagnosis", body = BuildDiagnosis),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_build_diagnosis() {}

    /// Get a build's AI explanation
    ///
    /// The explanation a language model wrote, or is writing, for this
    /// failed build. Poll while `status` is `pending`. Stored explanations
    /// stay readable after AI explanations are turned off.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/explanation", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Explanation", body = BuildExplanation),
            (status = 404, description = "Build not found, or never explained (`explanation_not_found`)", body = ApiError),
        )
    )]
    pub(super) fn get_build_explanation() {}

    /// Explain a failed build with AI
    ///
    /// Asks the language model in AI settings why the build failed. Sends the
    /// app, pipeline, branch and commit title, the failed step and its log
    /// (secrets are masked when logs are stored), and failed tests. Answers
    /// 200 with the stored explanation when there is one (unless `refresh`),
    /// or 202 with a `pending` one; poll `GET` until it is `ready` or
    /// `failed`. Needs permission to run builds in the app.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/explanation", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        request_body(content = Option<ExplainBuildRequest>, description = "Optional"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Stored explanation", body = BuildExplanation),
            (status = 202, description = "Being written", body = BuildExplanation),
            (status = 403, description = "Not allowed to run builds in this app", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "AI explanations are off (`ai_not_enabled`), or the build did not fail or has nothing to explain", body = ApiError),
            (status = 429, description = "The instance's daily limit of model calls is reached (`ai_limit_reached`)", body = ApiError),
        )
    )]
    pub(super) fn explain_build() {}

    /// Get a release rehearsal's findings
    ///
    /// What a rehearsal build checked for each store, blocking findings first. A rehearsal (`rehearsal: true` on `POST /v1/projects/{project_id}/builds`) signs and checks every store submission and submits nothing. Empty for a build that is not a rehearsal or has not reached its store checks.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/rehearsal", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Rehearsal findings", body = BuildRehearsalResponse),
            (status = 404, description = "Build not found", body = ApiError),
        )
    )]
    pub(super) fn get_build_rehearsal() {}

    /// Get store vitals
    ///
    /// Google Play crash and ANR rates with top issues, and App Store hang
    /// rate and launch time, for every app the caller's projects released to a
    /// store. The daemon reads the stores every few hours with the projects'
    /// publishing credentials and serves its latest copy.
    #[utoipa::path(get, path = "/v1/store-vitals", tag = "Releases",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store vitals", body = StoreVitalsResponse),
        )
    )]
    pub(super) fn get_store_vitals() {}

    /// Refresh store vitals
    ///
    /// Asks the daemon to read the stores now for the caller's apps, for
    /// example right after granting a missing permission. Waits up to 20
    /// seconds for the reads and returns what has been read by then. Apps read
    /// in the last 30 seconds are not read again.
    #[utoipa::path(post, path = "/v1/store-vitals/refresh", tag = "Releases",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store vitals after the refresh", body = StoreVitalsResponse),
        )
    )]
    pub(super) fn refresh_store_vitals() {}

    /// Get build detail
    #[utoipa::path(get, path = "/v1/builds/{build_id}", tag = "Builds",
        params(
            ("build_id" = String, Path, description = "Build ID"),
            ("wait" = Option<i64>, Query, description = "Hold the request up to this many seconds (1 to 60) until the build changes. Answers at once when the build has finished or changed after `since_updated_at`."),
            ("since_updated_at" = Option<i64>, Query, description = "With `wait`: the build's `updated_at` you last saw, in Unix seconds. Defaults to its current value."),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build detail", body = BuildDetailResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 429, description = "Too many requests are waiting for builds", body = ApiError),
        )
    )]
    pub(super) fn get_build() {}

    /// List installs of a build
    ///
    /// Who downloaded this build's files through an install page, share link
    /// or latest-build link.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/installs", tag = "Testers",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Installs, newest first", body = ListArtifactInstallsResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn list_build_installs() {}

    /// List sends of a build to tester groups
    #[utoipa::path(get, path = "/v1/builds/{build_id}/shares", tag = "Testers",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Sends, newest first", body = ListBuildSharesResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn list_build_shares() {}

    /// Send a build to a tester group
    ///
    /// Emails each member an install link and sends a browser notification to
    /// members who turned them on. Members without access to the app are
    /// listed with no_access and are not sent anything.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/shares", tag = "Testers",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("build_id" = String, Path, description = "Build ID")),
        request_body = SendBuildToGroupRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Sent", body = BuildShare),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 404, description = "Build or group not found", body = ApiError),
            (status = 409, description = "Build has not succeeded", body = ApiError),
        )
    )]
    pub(super) fn send_build_to_group() {}

    /// Keep a build's files
    ///
    /// Retention cleanup skips a kept build until it is unkept.
    #[utoipa::path(put, path = "/v1/builds/{build_id}/keep", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Kept"),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn keep_build() {}

    /// Stop keeping a build's files
    #[utoipa::path(delete, path = "/v1/builds/{build_id}/keep", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "No longer kept"),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn unkeep_build() {}

    /// List latest-build install links of a pipeline
    #[utoipa::path(get, path = "/v1/pipelines/{pipeline_id}/latest-links", tag = "Testers",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Links", body = ListLatestInstallLinksResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn list_latest_install_links() {}

    /// Create a latest-build install link
    ///
    /// A permanent link that always opens the newest successful build of the
    /// pipeline for one platform, optionally on one branch. The url is only
    /// returned here.
    #[utoipa::path(post, path = "/v1/pipelines/{pipeline_id}/latest-links", tag = "Testers",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = CreateLatestInstallLinkRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Created", body = LatestInstallLink),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn create_latest_install_link() {}

    /// Delete a latest-build install link
    #[utoipa::path(delete, path = "/v1/latest-links/{link_id}", tag = "Testers",
        params(("link_id" = String, Path, description = "Link ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Deleted"),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn delete_latest_install_link() {}

    /// List tester groups
    #[utoipa::path(get, path = "/v1/tester-groups", tag = "Testers",
        security(("bearer_auth" = [])),
        responses((status = 200, description = "Groups", body = ListTesterGroupsResponse))
    )]
    pub(super) fn list_tester_groups() {}

    /// Create a tester group
    #[utoipa::path(post, path = "/v1/tester-groups", tag = "Testers",
        request_body = TesterGroupRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Created", body = TesterGroup),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Owner or admin only", body = ApiError),
            (status = 409, description = "Name already used", body = ApiError),
        )
    )]
    pub(super) fn create_tester_group() {}

    /// Update a tester group
    #[utoipa::path(put, path = "/v1/tester-groups/{group_id}", tag = "Testers",
        params(("group_id" = String, Path, description = "Group ID")),
        request_body = TesterGroupRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated", body = TesterGroup),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Owner or admin only", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Name already used", body = ApiError),
        )
    )]
    pub(super) fn update_tester_group() {}

    /// Delete a tester group
    #[utoipa::path(delete, path = "/v1/tester-groups/{group_id}", tag = "Testers",
        params(("group_id" = String, Path, description = "Group ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Deleted"),
            (status = 403, description = "Owner or admin only", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn delete_tester_group() {}

    /// List recent tester feedback
    ///
    /// Feedback on builds of apps I can see, newest first.
    #[utoipa::path(get, path = "/v1/feedback/recent", tag = "Testers",
        params(("days" = Option<i64>, Query, description = "How far back, 1 to 30 days. Default 7.")),
        security(("bearer_auth" = [])),
        responses((status = 200, description = "Feedback", body = ListRecentFeedbackResponse))
    )]
    pub(super) fn list_recent_feedback() {}

    /// Start registering an iPhone or iPad
    ///
    /// Returns a profile url to open on the device. Installing the profile
    /// sends its UDID back and registers it on the pipeline's Apple team.
    #[utoipa::path(post, path = "/v1/pipelines/{pipeline_id}/device-registrations", tag = "Testers",
        params(("pipeline_id" = String, Path, description = "Pipeline ID")),
        request_body = CreateDeviceRegistrationRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Started", body = DeviceRegistration),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Pipeline cannot register devices", body = ApiError),
            (status = 412, description = "Needs an HTTPS public URL", body = ApiError),
        )
    )]
    pub(super) fn create_device_registration() {}

    /// Get a device registration
    #[utoipa::path(get, path = "/v1/device-registrations/{registration_id}", tag = "Testers",
        params(("registration_id" = String, Path, description = "Registration ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Registration", body = DeviceRegistration),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_device_registration() {}

    /// Get browser push settings
    #[utoipa::path(get, path = "/v1/web-push/config", tag = "Testers",
        params(("endpoint" = Option<String>, Query, description = "This browser's push endpoint, to report whether it is subscribed.")),
        security(("bearer_auth" = [])),
        responses((status = 200, description = "VAPID public key", body = WebPushConfig))
    )]
    pub(super) fn get_web_push_config() {}

    /// Subscribe this browser to push notifications
    #[utoipa::path(post, path = "/v1/web-push/subscriptions", tag = "Testers",
        request_body = WebPushSubscriptionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Subscribed"),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn subscribe_web_push() {}

    /// Unsubscribe a browser from push notifications
    #[utoipa::path(post, path = "/v1/web-push/unsubscribe", tag = "Testers",
        request_body = WebPushUnsubscribeRequest,
        security(("bearer_auth" = [])),
        responses((status = 204, description = "Unsubscribed"))
    )]
    pub(super) fn unsubscribe_web_push() {}

    /// Send a test push notification to my browsers
    #[utoipa::path(post, path = "/v1/web-push/test", tag = "Testers",
        security(("bearer_auth" = [])),
        responses(
            (status = 202, description = "Sent"),
            (status = 502, description = "No browser accepted it", body = ApiError),
        )
    )]
    pub(super) fn send_test_web_push() {}

    /// Cancel build
    ///
    /// Cancels a queued or running build.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/cancel", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build cancelled", body = CancelBuildResponse),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Build not in cancellable state", body = ApiError),
        )
    )]
    pub(super) fn cancel_build() {}

    /// Approve build
    ///
    /// Releases a build that is waiting for approval to the runner queue.
    /// Requires the project maintainer role.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/approve", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        request_body(content = BuildApprovalRequest, description = "Optional note for the audit log"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build approved and queued", body = BuildApprovalResponse),
            (status = 403, description = "Not a project maintainer", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Build is not waiting for approval", body = ApiError),
        )
    )]
    pub(super) fn approve_build() {}

    /// Reject build
    ///
    /// Cancels a build that is waiting for approval. Requires the project
    /// maintainer role.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/reject", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        request_body(content = BuildApprovalRequest, description = "Optional reason, shown on the build"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build rejected and canceled", body = BuildApprovalResponse),
            (status = 403, description = "Not a project maintainer", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Build is not waiting for approval", body = ApiError),
        )
    )]
    pub(super) fn reject_build() {}

    /// List releases
    ///
    /// Releases in projects the caller can read, newest first.
    #[utoipa::path(get, path = "/v1/releases", tag = "Releases",
        params(
            ("project_id" = Option<String>, Query, description = "Filter by project"),
            ("build_id" = Option<String>, Query, description = "Filter by build"),
            ("state" = Option<String>, Query, description = "Filter by one state or comma-separated states"),
            ("origin" = Option<String>, Query, description = "Filter by origin: oore or adopted"),
            ("limit" = Option<i64>, Query, description = "Page size, 1 to 200 (default 50)"),
            ("offset" = Option<i64>, Query, description = "Page offset (default 0)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Release list", body = ListReleasesResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_releases() {}

    /// Create release
    ///
    /// Records a release for a succeeded build. Requires the project maintainer role.
    #[utoipa::path(post, path = "/v1/releases", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
        ),
        request_body = CreateReleaseRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Created release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "Build has not succeeded", body = ApiError),
        )
    )]
    pub(super) fn create_release() {}

    /// Get release
    ///
    /// Release detail with its full state history, oldest first.
    #[utoipa::path(get, path = "/v1/releases/{release_id}", tag = "Releases",
        params(("release_id" = String, Path, description = "Release ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Release detail", body = ReleaseDetailResponse),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_release() {}

    /// Raise rollout
    ///
    /// Raises the rollout to `fraction`, or to the next policy step. Raising to 1 completes the release. Requires maintainer. Writes history, an audit log entry, and a release event.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/raise", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `fraction` is accepted by raise only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn raise_release() {}

    /// Pause rollout
    ///
    /// Stops scheduled steps. Requires developer or maintainer. Writes history, an audit log entry, and a release event.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/pause", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `fraction` is accepted by raise only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn pause_release() {}

    /// Resume rollout
    ///
    /// Resumes a paused or halted release; the next step is one interval away. Requires maintainer. Writes history, an audit log entry, and a release event.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/resume", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `fraction` is accepted by raise only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn resume_release() {}

    /// Halt rollout
    ///
    /// Halts the rollout at the store. A halted release never advances until resumed. Requires developer or maintainer. Writes history, an audit log entry, and a release event.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/halt", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `fraction` is accepted by raise only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn halt_release() {}

    /// Complete rollout
    ///
    /// Rolls out to 100%. Requires maintainer. Writes history, an audit log entry, and a release event.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/complete", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `fraction` is accepted by raise only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn complete_release() {}

    /// Approve release
    ///
    /// Records the maintainer approval required by the release policy. Writes history, an audit log entry, and a release event.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/approve", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `fraction` is accepted by raise only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn approve_release() {}

    /// Check the store again
    ///
    /// Reads App Store Connect on the next monitor pass, for a blocked release or one waiting on Apple. Requires developer or maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/retry", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn retry_release() {}

    /// Release the approved version now
    ///
    /// Asks App Store Connect to release a version App Review approved and that waits for a manual or scheduled release. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/release_now", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn release_now_release() {}

    /// Resubmit for review
    ///
    /// Submits a rejected App Store version for App Review again, with the build it has. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/resubmit", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn resubmit_release() {}

    /// Pull from review
    ///
    /// Takes the App Store version out of App Review, waiting or in review, or approved and not yet released. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/pull_from_review", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn pull_from_review_release() {}

    /// Mark sent for review
    ///
    /// Records that a Play release held in Play Console was sent for review there. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/mark_sent_for_review", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn mark_sent_for_review_release() {}

    /// Mark rejected
    ///
    /// Records that Google Play rejected a release Play Console held for review. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/mark_rejected", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn mark_rejected_release() {}

    /// Attach a rollout schedule
    ///
    /// Hands a Play rollout's steps to Oore with `policy`, also for a release made outside Oore. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/attach_schedule", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn attach_schedule_release() {}

    /// Detach the rollout schedule
    ///
    /// Stops Oore stepping the rollout; it stays where it is until changed. Requires maintainer. Writes history and an audit log entry.
    #[utoipa::path(post, path = "/v1/releases/{release_id}/detach_schedule", tag = "Releases",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("release_id" = String, Path, description = "Release ID")),
        request_body(content = Option<ReleaseActionRequest>, description = "Optional reason; `policy` is accepted by attach_schedule only"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated release", body = Release),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not allowed in the current state", body = ApiError),
            (status = 502, description = "The store rejected the change", body = ApiError),
        )
    )]
    pub(super) fn detach_schedule_release() {}

    /// Sync store releases
    ///
    /// Reads Google Play tracks and App Store Connect versions for the apps Oore's pipelines publish, and follows the releases made outside Oore as `adopted` releases. Runs every 15 minutes on its own. Requires maintainer of each project synced.
    #[utoipa::path(post, path = "/v1/releases/store-sync", tag = "Releases",
        request_body(content = StoreSyncRequest, description = "Optional project"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "What the sync read and adopted", body = StoreSyncResponse),
            (status = 403, description = "Permission denied", body = ApiError),
        )
    )]
    pub(super) fn sync_store_releases() {}

    /// List release events
    ///
    /// Recent release history entries across projects the caller can read, newest first.
    #[utoipa::path(get, path = "/v1/release-events", tag = "Releases",
        params(
            ("project_id" = Option<String>, Query, description = "Filter by project"),
            ("limit" = Option<i64>, Query, description = "Page size, 1 to 200 (default 50)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Release activity", body = ListReleaseActivityResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_release_events() {}

    /// Get a version's release notes
    ///
    /// The release notes of one app version, such as 2.5.1. Every build of the version shows them, and its store uploads and promotions send them: TestFlight "What to Test", App Store "What's New" and Google Play.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/release-notes/{version_name}", tag = "Releases",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("version_name" = String, Path, description = "App version name, such as 2.5.1"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Release notes", body = VersionReleaseNotes),
            (status = 404, description = "The version has no notes yet", body = ApiError),
        )
    )]
    pub(super) fn get_release_notes() {}

    /// Write a version's release notes
    ///
    /// Replaces the notes and stops Oore drafting them from commits. Notes read from the repository are refused with 409 `notes_in_repository`: change the file instead.
    #[utoipa::path(put, path = "/v1/projects/{project_id}/release-notes/{version_name}", tag = "Releases",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("version_name" = String, Path, description = "App version name, such as 2.5.1"),
        ),
        request_body = UpdateVersionReleaseNotesRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Release notes", body = VersionReleaseNotes),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 404, description = "No build of the app is this version", body = ApiError),
            (status = 409, description = "The notes come from the repository", body = ApiError),
        )
    )]
    pub(super) fn update_release_notes() {}

    /// Draft a version's release notes from commits
    ///
    /// Commit titles, without authors, since the last version that reached a store, up to the version's newest build. Nothing is saved.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/release-notes/{version_name}/draft", tag = "Releases",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("version_name" = String, Path, description = "App version name, such as 2.5.1"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Drafted notes", body = ReleaseNotesDraftResponse),
            (status = 404, description = "No build of the app is this version", body = ApiError),
        )
    )]
    pub(super) fn draft_release_notes() {}

    /// List release freezes
    ///
    /// The instance-wide freeze and the freezes of apps the caller can read. While a freeze holds an app, store uploads are skipped, promotions and rollout changes that reach more users are refused, and scheduled rollout steps wait.
    #[utoipa::path(get, path = "/v1/release-freezes", tag = "Releases",
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Release freezes", body = ListReleaseFreezesResponse),
        )
    )]
    pub(super) fn list_release_freezes() {}

    /// Freeze releases
    ///
    /// Freeze one app (maintainer) or every app (instance owner or admin, no project_id). Freezing again replaces the reason.
    #[utoipa::path(put, path = "/v1/release-freezes", tag = "Releases",
        request_body = SetReleaseFreezeRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "The freeze", body = ReleaseFreeze),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn set_release_freeze() {}

    /// Lift a release freeze
    #[utoipa::path(delete, path = "/v1/release-freezes/{freeze_id}", tag = "Releases",
        params(("freeze_id" = String, Path, description = "Freeze ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Lifted"),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 404, description = "Freeze not found", body = ApiError),
        )
    )]
    pub(super) fn delete_release_freeze() {}

    // ── Environments ──

    /// List project environments
    ///
    /// Environments in promotion order, each with its newest release, plus pending promotions and the most recent decided ones.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/environments", tag = "Environments",
        params(("project_id" = String, Path, description = "Project ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Environments and promotions", body = ListProjectEnvironmentsResponse),
            (status = 404, description = "Project not found", body = ApiError),
        )
    )]
    pub(super) fn list_project_environments() {}

    /// Create environment
    ///
    /// Adds an environment at the end of the promotion path. Requires the project maintainer role. A release recorded on the environment's store and track belongs to it.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/environments", tag = "Environments",
        params(("project_id" = String, Path, description = "Project ID")),
        request_body = CreateProjectEnvironmentRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Created environment", body = ProjectEnvironment),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Project not found", body = ApiError),
            (status = 409, description = "Key, or store and track, already used", body = ApiError),
        )
    )]
    pub(super) fn create_project_environment() {}

    /// Update environment
    ///
    /// Changes the name, track, approval rule, rollout policy or position. Requires the project maintainer role.
    #[utoipa::path(patch, path = "/v1/projects/{project_id}/environments/{environment_id}", tag = "Environments",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("environment_id" = String, Path, description = "Environment ID"),
        ),
        request_body = UpdateProjectEnvironmentRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Updated environment", body = ProjectEnvironment),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Store and track already used", body = ApiError),
        )
    )]
    pub(super) fn update_project_environment() {}

    /// Delete environment
    ///
    /// Its releases stay without an environment; its promotions are removed. Requires the project maintainer role.
    #[utoipa::path(delete, path = "/v1/projects/{project_id}/environments/{environment_id}", tag = "Environments",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("environment_id" = String, Path, description = "Environment ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Deleted", body = OkResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "A promotion is in progress", body = ApiError),
        )
    )]
    pub(super) fn delete_project_environment() {}

    /// Check a promotion's store readiness
    ///
    /// What would stop promoting the build into the environment, blocking findings first. Only a promotion of a TestFlight build to the App Store has checks: the store readiness check an App Store upload runs (age rating questions, App Review contact details when the environment submits for review, another open submission, refusals remembered from the last submission) and whether App Store Connect has an editable App Store version for the build's version. Other environments answer with no items. Requires project read access.
    #[utoipa::path(get, path = "/v1/projects/{project_id}/environments/{environment_id}/readiness", tag = "Environments",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("environment_id" = String, Path, description = "Environment ID"),
            ("build_id" = String, Query, description = "The build to promote"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Store readiness for the promotion", body = StoreReadinessResponse),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Project, environment or build not found", body = ApiError),
        )
    )]
    pub(super) fn get_promotion_readiness() {}

    /// Promote build
    ///
    /// Puts the version a build's live Google Play release already uploaded on the environment's track and records a release with the environment's rollout policy. Nothing is rebuilt. Promoting straight in requires the maintainer role; when the environment requires approval, a developer may ask and the promotion waits as `pending` without touching the store. Writes an audit log entry.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/promotions", tag = "Environments",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("project_id" = String, Path, description = "Project ID")),
        request_body = CreatePromotionRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "The promotion, completed or pending", body = EnvironmentPromotion),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Project, environment or build not found", body = ApiError),
            (status = 409, description = "Already in the environment, pending, unsupported store, or no live release to promote", body = ApiError),
            (status = 502, description = "The store rejected the promotion", body = ApiError),
        )
    )]
    pub(super) fn promote_build() {}

    /// Approve promotion
    ///
    /// Approves a pending promotion and makes the store change as the approver. Requires one of the environment's approvers (by default any maintainer). API tokens cannot decide promotions. Writes an audit log entry.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/promotions/{promotion_id}/approve", tag = "Environments",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("promotion_id" = String, Path, description = "Promotion ID"),
        ),
        request_body(content = Option<PromotionDecisionRequest>, description = "Optional reason"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Completed promotion", body = EnvironmentPromotion),
            (status = 403, description = "Not one of the environment's approvers, or an API token", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not pending, or the build changed while it waited", body = ApiError),
            (status = 502, description = "The store rejected the promotion", body = ApiError),
        )
    )]
    pub(super) fn approve_promotion() {}

    /// Reject promotion
    ///
    /// Rejects a pending promotion; nothing changes at the store. Requires one of the environment's approvers (by default any maintainer). API tokens cannot decide promotions. Writes an audit log entry.
    #[utoipa::path(post, path = "/v1/projects/{project_id}/promotions/{promotion_id}/reject", tag = "Environments",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("promotion_id" = String, Path, description = "Promotion ID"),
        ),
        request_body(content = Option<PromotionDecisionRequest>, description = "Optional reason"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Rejected promotion", body = EnvironmentPromotion),
            (status = 403, description = "Not one of the environment's approvers, or an API token", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "Not pending", body = ApiError),
        )
    )]
    pub(super) fn reject_promotion() {}

    /// Re-run build
    ///
    /// Creates a new build cloning the original build's config_snapshot, branch, and commit_sha.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/rerun", tag = "Builds",
        params(
            ("Idempotency-Key" = Option<String>, Header, description = "Send the same key when you retry: a request with a key already used in the last 24 hours, with the same body, answers with the first response and the header `Idempotent-Replayed: true` instead of acting again. The same key with another body answers 409 `idempotency_key_reused`."),
            ("build_id" = String, Path, description = "Source build ID to re-run")),
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Re-run build queued", body = RerunBuildResponse),
            (status = 404, description = "Source build not found", body = ApiError),
            (status = 409, description = "Source build is not in a terminal state", body = ApiError),
        )
    )]
    pub(super) fn rerun_build() {}

    /// Retry a build step
    ///
    /// Queues a new build that runs one store upload of a finished build again,
    /// plus any later upload that has not succeeded, with the artifacts the
    /// build already stored. Only steps listed in the build's
    /// `retryable_steps` can be retried; other steps need a full re-run.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/retry-step", tag = "Builds",
        params(("build_id" = String, Path, description = "Build whose step to retry")),
        request_body = RetryBuildStepRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Retry build queued", body = RerunBuildResponse),
            (status = 400, description = "The step can never be retried on its own", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "The build is still running, or this step cannot be retried for it", body = ApiError),
        )
    )]
    pub(super) fn retry_build_step() {}

    /// List build feedback
    ///
    /// Notes testers sent about this build, oldest first. Needs read access
    /// to the build's project.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/feedback", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Feedback for the build", body = ListBuildFeedbackResponse),
            (status = 404, description = "Build not found", body = ApiError),
        )
    )]
    pub(super) fn list_build_feedback() {}

    /// Send build feedback
    ///
    /// Files a tester's note against a build, with optional device, OS
    /// version, app version and a PNG, JPEG or WebP screenshot of up to
    /// 5 MiB. Anyone who can install the build's artifacts can send one. The
    /// note shows on the build's timeline and is sent to the project's
    /// notification channels as a `qa_feedback` event. Each person can send
    /// 10 notes per 10 minutes.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/feedback", tag = "Builds",
        params(("build_id" = String, Path, description = "Build ID")),
        request_body = CreateBuildFeedbackRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 201, description = "Feedback recorded", body = BuildFeedback),
            (status = 400, description = "Missing message, a field too long, or an artifact from another build", body = ApiError),
            (status = 403, description = "Permission denied", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "A screenshot was attached but artifact storage is not configured", body = ApiError),
            (status = 413, description = "Screenshot larger than 5 MiB", body = ApiError),
            (status = 415, description = "Screenshot is not a PNG, JPEG or WebP image", body = ApiError),
            (status = 429, description = "Too much feedback sent recently", body = ApiError),
        )
    )]
    pub(super) fn create_build_feedback() {}

    /// Get a build feedback screenshot
    ///
    /// Returns the screenshot attached to a feedback note, with the image
    /// type detected from its bytes. Needs read access to the build's project.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/feedback/{feedback_id}/screenshot", tag = "Builds",
        params(
            ("build_id" = String, Path, description = "Build ID"),
            ("feedback_id" = String, Path, description = "Feedback ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Screenshot image", body = BinaryPayload, content_type = "image/*"),
            (status = 404, description = "Build, feedback or screenshot not found", body = ApiError),
            (status = 500, description = "The screenshot could not be read from artifact storage", body = ApiError),
        )
    )]
    pub(super) fn get_build_feedback_screenshot() {}

    // ── Runners ──

    /// Register runner
    ///
    /// Registers a new build runner and returns a runner authentication token.
    #[utoipa::path(post, path = "/v1/runners/register", tag = "Runners",
        request_body = RegisterRunnerRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Runner registered", body = RegisterRunnerResponse),
        )
    )]
    pub(super) fn register_runner() {}

    /// List runners
    #[utoipa::path(get, path = "/v1/runners", tag = "Runners",
        params(
            ("q" = Option<String>, Query, description = "Search runners"),
            ("sort" = Option<String>, Query, description = "Sort field"),
            ("direction" = Option<String>, Query, description = "Sort direction"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Runner list", body = ListRunnersResponse),
        )
    )]
    pub(super) fn list_runners() {}

    /// Get runner
    ///
    /// Retrieves a single runner by ID, including its current status and health information.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}", tag = "Runners",
        params(("runner_id" = String, Path, description = "Runner ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Runner details", body = UpdateRunnerResponse),
            (status = 404, description = "Runner not found", body = ApiError),
        )
    )]
    pub(super) fn get_runner() {}

    /// Update runner
    #[utoipa::path(patch, path = "/v1/runners/{runner_id}", tag = "Runners",
        params(("runner_id" = String, Path, description = "Runner ID")),
        request_body = UpdateRunnerRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Runner updated", body = UpdateRunnerResponse),
        )
    )]
    pub(super) fn update_runner() {}

    /// Delete runner
    ///
    /// Deletes a user-registered runner that has never claimed a build.
    #[utoipa::path(delete, path = "/v1/runners/{runner_id}", tag = "Runners",
        params(("runner_id" = String, Path, description = "Runner ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Runner deleted"),
            (status = 403, description = "Insufficient permissions", body = ApiError),
            (status = 404, description = "Runner not found", body = ApiError),
            (status = 409, description = "Managed runner or runner with builds", body = ApiError),
        )
    )]
    pub(super) fn delete_runner() {}

    /// Purge runner caches
    ///
    /// Asks a runner to delete its dependency caches (pub, Gradle, CocoaPods and
    /// Xcode DerivedData). The runner purges before its next build and clears
    /// `cache_purge_requested_at` through its heartbeat.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/caches/purge", tag = "Runners",
        params(("runner_id" = String, Path, description = "Runner ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Purge requested", body = UpdateRunnerResponse),
            (status = 403, description = "Insufficient permissions", body = ApiError),
            (status = 404, description = "Runner not found", body = ApiError),
        )
    )]
    pub(super) fn purge_runner_caches() {}

    /// Runner heartbeat
    ///
    /// Sends a heartbeat from a runner to report its status. Authenticated via runner token.
    /// `capabilities.caches` carries dependency cache sizes; the response carries a pending
    /// cache purge request.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/heartbeat", tag = "Runners",
        params(("runner_id" = String, Path, description = "Runner ID")),
        request_body = RunnerHeartbeatRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Heartbeat recorded", body = RunnerHeartbeatResponse),
        )
    )]
    pub(super) fn runner_heartbeat() {}

    /// Claim job
    ///
    /// Runner claims the next queued build. Returns `null` job if no builds are available.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/claim", tag = "Runners",
        params(("runner_id" = String, Path, description = "Runner ID")),
        request_body = ClaimJobRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Job claimed (or null)", body = ClaimJobResponse),
        )
    )]
    pub(super) fn claim_job() {}

    /// Discover a private GitLab repository for checkout
    ///
    /// Internal Git smart-HTTP endpoint. The runner token is accepted only for
    /// the repository assigned to this job; GitLab credentials remain server-side.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}/gitlab/{git_path}", tag = "Runners",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("git_path" = String, Path, description = "Multi-segment assigned repository info/refs path; preserve slash separators"),
            ("service" = String, Query, description = "Must be git-upload-pack"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Git upload-pack discovery response", body = BinaryPayload, content_type = "application/x-git-upload-pack-advertisement"),
            (status = 403, description = "Repository path does not match the assigned job", body = ApiError),
        )
    )]
    pub(super) fn gitlab_checkout_discovery() {}

    /// Stream a private GitLab upload-pack request
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/gitlab/{git_path}", tag = "Runners",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("git_path" = String, Path, description = "Multi-segment assigned repository git-upload-pack path; preserve slash separators"),
        ),
        request_body(content = BinaryPayload, description = "Git upload-pack request", content_type = "application/x-git-upload-pack-request"),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Git upload-pack response", body = BinaryPayload, content_type = "application/x-git-upload-pack-result"),
            (status = 403, description = "Repository path does not match the assigned job", body = ApiError),
        )
    )]
    pub(super) fn gitlab_checkout_upload_pack() {}

    /// Update job status
    ///
    /// Runner reports build status transitions and step results.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/status", tag = "Runners",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        request_body = UpdateJobStatusRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Status updated", body = BuildDetailResponse),
            (status = 409, description = "Invalid state transition", body = ApiError),
        )
    )]
    pub(super) fn update_job_status() {}

    /// Report build identity
    ///
    /// Runner reports the commit title and author and the app version once
    /// it has checked out the build's source.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/identity", tag = "Runners",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        request_body = ReportBuildIdentityRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 204, description = "Identity stored"),
            (status = 403, description = "The build is not assigned to this runner", body = ApiError),
        )
    )]
    pub(super) fn report_build_identity() {}

    /// Get job status
    ///
    /// Runner checks the current status of its assigned build.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}", tag = "Runners",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Job status", body = JobStatusResponse),
        )
    )]
    pub(super) fn get_job_status() {}

    /// Get job-scoped Android signing material
    ///
    /// Returns Android signing profiles only to the assigned runner while the
    /// job is active. Both the runner bearer token and job-scoped signing grant
    /// are required.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}/android-signing", tag = "Pipeline Signing",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Android signing material", body = RunnerAndroidSigningResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "Job is not active", body = ApiError),
            (status = 500, description = "Signing material could not be loaded", body = ApiError),
        )
    )]
    pub(super) fn get_job_android_signing() {}

    /// Get job-scoped secrets
    ///
    /// Returns resolved instance, project and pipeline secrets (narrowest scope
    /// wins) only to the assigned runner while the job is active. Both the runner
    /// bearer token and job-scoped signing grant are required.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}/secrets", tag = "Secrets",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Resolved secrets", body = RunnerJobSecretsResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "Job is not active", body = ApiError),
            (status = 500, description = "Secrets could not be loaded", body = ApiError),
        )
    )]
    pub(super) fn get_job_secrets() {}

    /// Get job publish plan
    ///
    /// Returns enabled store publish settings and the build changelog to the
    /// assigned runner while the job is active.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}/publish", tag = "Pipeline Publishing",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Publish plan", body = RunnerPublishPlan),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 409, description = "Job is not active", body = ApiError),
        )
    )]
    pub(super) fn get_job_publish_plan() {}

    /// Get artifacts for a step retry
    ///
    /// Returns the source build's stored artifacts that a retry job uploads,
    /// with short-lived download URLs, while the job is active.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}/retry-artifacts", tag = "Runners",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Artifacts to reuse", body = RunnerRetryArtifactsResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 409, description = "Job is not active or is not a step retry", body = ApiError),
        )
    )]
    pub(super) fn get_job_retry_artifacts() {}

    /// Report a store upload
    ///
    /// Records a completed store upload for an active job.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/publish-results", tag = "Pipeline Publishing",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        request_body = RunnerPublishResult,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Recorded", body = OkResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 409, description = "Job is not active", body = ApiError),
        )
    )]
    pub(super) fn report_job_publish_result() {}

    /// Report a release rehearsal
    ///
    /// Records what a rehearsal build's checks found for one store, and returns them with Oore's own store readiness findings added.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/rehearsal", tag = "Pipeline Publishing",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        request_body = RunnerRehearsalReport,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Recorded", body = RunnerRehearsalReportResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 409, description = "Job is not active or is not a rehearsal", body = ApiError),
        )
    )]
    pub(super) fn report_job_rehearsal() {}

    /// Read App Store Connect before an upload
    ///
    /// What App Store Connect already has for the signed IPA's app and version: whether the app exists, the highest build number uploaded for the version, the version's state and the live version. The runner turns them into pre-flight findings before it uploads. Uses the pipeline's App Store Connect API key.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/app-store-preflight", tag = "Pipeline Publishing",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        request_body = RunnerAppStorePreflightRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "What App Store Connect has", body = RunnerAppStorePreflightResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 409, description = "Job is not active", body = ApiError),
        )
    )]
    pub(super) fn check_job_app_store_preflight() {}

    /// Get job-scoped iOS signing material
    ///
    /// Returns the iOS signing bundle only to the assigned runner while the job
    /// is active. Both the runner bearer token and job-scoped signing grant are
    /// required.
    #[utoipa::path(get, path = "/v1/runners/{runner_id}/jobs/{job_id}/ios-signing", tag = "Pipeline Signing",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
            ("x-oore-signing-token" = String, Header, description = "Job-scoped signing grant"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "iOS signing material", body = RunnerIosSigningResponse),
            (status = 401, description = "Runner authentication or signing grant is missing or invalid", body = ApiError),
            (status = 403, description = "Runner does not match the active assignment", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "Job is not active", body = ApiError),
            (status = 500, description = "Signing material could not be loaded", body = ApiError),
        )
    )]
    pub(super) fn get_job_ios_signing() {}

    // ── Build Logs ──

    /// Append build logs
    ///
    /// Runner appends log chunks to a build. Max 10,000 lines per build, 4KB per line.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/logs", tag = "Build Logs",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        request_body = AppendBuildLogsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Logs appended", body = AppendBuildLogsResponse),
        )
    )]
    pub(super) fn append_build_logs() {}

    /// Get build logs
    ///
    /// Returns paginated historical build logs.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/logs", tag = "Build Logs",
        params(
            ("build_id" = String, Path, description = "Build ID"),
            ("after_sequence" = Option<i64>, Query, description = "Return logs after this sequence"),
            ("limit" = Option<i64>, Query, description = "Page size (default 1000, at most 5000)"),
            ("step" = Option<String>, Query, description = "Only lines of this step, by its name in the build's `step_results`"),
            ("tail" = Option<i64>, Query, description = "Only the last this many matching lines (at most 5000)"),
            ("search" = Option<String>, Query, description = "Only lines containing this text, ignoring case. At most 200 characters."),
            ("context" = Option<i64>, Query, description = "With `search`, also this many lines before and after each match (0 to 50)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Build logs. With `step`, `tail` or `search`, `total` counts the matching lines. With `Accept: text/plain`, the lines alone, one per line, and the count in `X-Oore-Log-Total`.",
                content(
                    (BuildLogsResponse = "application/json"),
                    (String = "text/plain"),
                ),
            ),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn get_build_logs() {}

    /// Stream live events (SSE)
    ///
    /// Server-sent event stream of build, runner and release changes, so
    /// clients can refresh without polling. Every connection starts with a
    /// `ready` event (`EventStreamReady`). Then: `build` (`BuildChangedEvent`),
    /// `release` (`ReleaseChangedEvent`), `runner` (`RunnerChangedEvent`, only
    /// for users who can read runners), `resync` (`EventStreamResync`, events
    /// were dropped and clients should refetch) and `done` (the stream ends,
    /// data is the reason). Build and release events are limited to projects
    /// the caller can read. Build, release and runner events carry an
    /// increasing SSE `id`. A client that reconnects with `Last-Event-ID` (or
    /// `since`) gets the events it missed first; when they are no longer kept,
    /// it gets a `resync` with reason `replay_unavailable` and should refetch.
    /// Without either, refetch once on `ready`. Comment keepalives are sent
    /// every 15 seconds.
    #[utoipa::path(get, path = "/v1/events", tag = "Events",
        params(
            ("project_id" = Option<String>, Query, description = "Only send build and release events for this project"),
            ("since" = Option<i64>, Query, description = "Replay events after this event id, like `Last-Event-ID`"),
            ("Last-Event-ID" = Option<String>, Header, description = "The id of the last event received; events after it are replayed first"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "SSE event stream", body = String, content_type = "text/event-stream"),
            (status = 401, description = "Missing or invalid token", body = ApiError),
            (status = 403, description = "No read access to the project", body = ApiError),
            (status = 429, description = "Too many open event streams", body = ApiError),
        )
    )]
    pub(super) fn stream_events() {}

    /// Report test results
    ///
    /// Runner reports the tests parsed from one build step. Reports from
    /// several steps of a build add up. Only accepted while the build runs.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/test-results", tag = "Builds",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        request_body = RunnerTestReport,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Recorded", body = OkResponse),
            (status = 403, description = "Runner does not match the assignment", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "Build is not running", body = ApiError),
        )
    )]
    pub(super) fn report_job_test_results() {}

    /// Get build test results
    ///
    /// Returns the test summary and failed tests of a build. Each failure
    /// carries its outcome in recent test-reporting builds of the same
    /// pipeline and whether it looks flaky.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/tests", tag = "Builds",
        params(
            ("build_id" = String, Path, description = "Build ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Test results", body = BuildTestResultsResponse),
            (status = 404, description = "Build not found", body = ApiError),
        )
    )]
    pub(super) fn get_build_test_results() {}

    /// Report the analyzer summary
    ///
    /// Runner reports the `dart analyze --format=json` summary of a build. A
    /// later report replaces an earlier one. Only accepted while the build
    /// runs.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/analysis", tag = "Builds",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        request_body = RunnerAnalyzerReport,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Recorded", body = OkResponse),
            (status = 403, description = "Runner does not match the assignment", body = ApiError),
            (status = 404, description = "Build not found", body = ApiError),
            (status = 409, description = "Build is not running", body = ApiError),
        )
    )]
    pub(super) fn report_job_analysis() {}

    /// Get the build's analyzer summary
    ///
    /// Returns the `dart analyze` counts and most severe diagnostics of a
    /// build, with the baseline build on the base branch it compares with.
    /// `analysis` is `null` when the build reported none.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/analysis", tag = "Builds",
        params(
            ("build_id" = String, Path, description = "Build ID"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Analyzer summary", body = BuildAnalysisResponse),
            (status = 404, description = "Build not found", body = ApiError),
        )
    )]
    pub(super) fn get_build_analysis() {}

    /// Stream build logs (SSE)
    ///
    /// Server-sent event stream of build logs. Requires a short-lived streaming
    /// token obtained from `POST /v1/builds/{build_id}/stream-token`.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/logs/stream", tag = "Build Logs",
        params(
            ("build_id" = String, Path, description = "Build ID"),
            ("token" = Option<String>, Query, description = "Short-lived streaming token; omit when bearer authentication is used"),
        ),
        security(("bearer_auth" = []), ()),
        responses(
            (status = 200, description = "SSE log stream", body = String, content_type = "text/event-stream"),
            (status = 401, description = "Invalid or expired token", body = ApiError),
        )
    )]
    pub(super) fn stream_build_logs() {}

    /// Create stream token
    ///
    /// Exchanges a session token for a short-lived (5 min) streaming token
    /// suitable for use in SSE query parameters.
    #[utoipa::path(post, path = "/v1/builds/{build_id}/stream-token", tag = "Build Logs",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Streaming token created", body = StreamTokenResponse),
        )
    )]
    pub(super) fn create_stream_token() {}

    // ── Artifacts ──

    /// Create artifact
    ///
    /// Runner creates an artifact record and gets a signed upload URL.
    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/artifacts", tag = "Artifacts",
        params(
            ("runner_id" = String, Path, description = "Runner ID"),
            ("job_id" = String, Path, description = "Build/Job ID"),
        ),
        request_body = CreateArtifactRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Artifact created with upload URL", body = CreateArtifactResponse),
        )
    )]
    pub(super) fn create_artifact() {}

    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/artifacts/{artifact_id}/complete", tag = "Artifacts",
        params(
            ("runner_id" = String, Path),
            ("job_id" = String, Path),
            ("artifact_id" = String, Path),
        ),
        request_body = CompleteArtifactRequest,
        security(("bearer_auth" = [])),
        responses((status = 200, body = CompleteArtifactResponse))
    )]
    pub(super) fn complete_artifact() {}

    #[utoipa::path(post, path = "/v1/runners/{runner_id}/jobs/{job_id}/artifacts/{artifact_id}/abort", tag = "Artifacts",
        params(
            ("runner_id" = String, Path),
            ("job_id" = String, Path),
            ("artifact_id" = String, Path),
        ),
        request_body = CompleteArtifactRequest,
        security(("bearer_auth" = [])),
        responses((status = 200, body = CompleteArtifactResponse))
    )]
    pub(super) fn abort_artifact() {}

    /// List build artifacts
    #[utoipa::path(get, path = "/v1/builds/{build_id}/artifacts", tag = "Artifacts",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Artifact list", body = ListArtifactsResponse),
        )
    )]
    pub(super) fn list_artifacts() {}

    /// Get build artifact sizes
    ///
    /// Returns the size of each artifact the build published and its change
    /// from the latest earlier successful build of the same pipeline on the
    /// base branch: a pull request's target branch, otherwise the project's
    /// default branch.
    #[utoipa::path(get, path = "/v1/builds/{build_id}/sizes", tag = "Artifacts",
        params(("build_id" = String, Path, description = "Build ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Artifact sizes and changes", body = BuildSizeReport),
            (status = 404, description = "Build not found", body = ApiError),
        )
    )]
    pub(super) fn get_build_size_report() {}

    /// List available artifacts across a project
    #[utoipa::path(get, path = "/v1/projects/{project_id}/artifacts", tag = "Artifacts",
        params(
            ("project_id" = String, Path, description = "Project ID"),
            ("limit" = Option<i64>, Query, description = "Maximum artifacts to return (defaults to 200, max 200)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Project artifact list", body = ListArtifactsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
        )
    )]
    pub(super) fn list_project_artifacts() {}

    /// List available artifacts for a bounded set of builds
    #[utoipa::path(post, path = "/v1/artifacts/query", tag = "Artifacts",
        request_body = ListBuildArtifactsRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Artifact list", body = ListArtifactsResponse),
            (status = 400, description = "Too many build IDs", body = ApiError),
        )
    )]
    pub(super) fn list_build_artifacts() {}

    /// Generate download link
    ///
    /// Returns a signed download URL for an artifact. URLs expire after 15 minutes.
    #[utoipa::path(post, path = "/v1/artifacts/{artifact_id}/download-link", tag = "Artifacts",
        params(("artifact_id" = String, Path, description = "Artifact ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Signed download URL", body = ArtifactDownloadLinkResponse),
            (status = 404, description = "Artifact not found", body = ApiError),
        )
    )]
    pub(super) fn generate_download_link() {}

    /// Create device install link
    ///
    /// Creates a one-hour install session for an APK or install-ready signed IPA.
    /// QA viewers may use this endpoint through their artifact read permission.
    #[utoipa::path(post, path = "/v1/artifacts/{artifact_id}/install-link", tag = "Artifacts",
        params(("artifact_id" = String, Path, description = "Artifact ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Device install session", body = ArtifactInstallLinkResponse),
            (status = 404, description = "Artifact not found", body = ApiError),
            (status = 410, description = "Artifact expired", body = ApiError),
            (status = 412, description = "External HTTPS access is not ready", body = ApiError),
            (status = 422, description = "Artifact is not install-ready", body = ApiError),
        )
    )]
    pub(super) fn create_artifact_install_link() {}

    /// Upload an artifact to local storage
    ///
    /// Stores a bounded binary artifact using the signed path token. The token
    /// is the authorization; no session bearer token is used.
    #[utoipa::path(put, path = "/v1/artifacts/local-upload/{token}", tag = "Artifacts",
        params(
            ("token" = String, Path, description = "Signed local upload token"),
        ),
        request_body(content = BinaryPayload, description = "Raw artifact bytes", content_type = "application/octet-stream"),
        responses(
            (status = 200, description = "Artifact stored"),
            (status = 401, description = "Upload token is invalid or expired", body = ApiError),
            (status = 413, description = "Artifact exceeds the configured upload limit", body = ApiError),
            (status = 500, description = "Artifact storage failed", body = ApiError),
        )
    )]
    pub(super) fn upload_local_artifact() {}

    /// Download an artifact from local storage
    ///
    /// Returns the artifact bytes using the signed path token.
    #[utoipa::path(get, path = "/v1/artifacts/download/{token}", tag = "Artifacts",
        params(
            ("token" = String, Path, description = "Signed local download token"),
        ),
        responses(
            (status = 200, description = "Artifact bytes", body = BinaryPayload, content_type = "application/octet-stream"),
            (status = 404, description = "Artifact not found or token expired", body = ApiError),
            (status = 500, description = "Artifact storage failed", body = ApiError),
        )
    )]
    pub(super) fn download_local_artifact() {}

    /// Download an artifact from the legacy local-storage route
    ///
    /// Backward-compatible alias for signed local artifact downloads.
    #[utoipa::path(get, path = "/v1/artifacts/local-download/{token}", tag = "Artifacts",
        params(
            ("token" = String, Path, description = "Signed local download token"),
        ),
        responses(
            (status = 200, description = "Artifact bytes", body = BinaryPayload, content_type = "application/octet-stream"),
            (status = 404, description = "Artifact not found or token expired", body = ApiError),
            (status = 500, description = "Artifact storage failed", body = ApiError),
        )
    )]
    pub(super) fn download_local_artifact_legacy() {}

    /// Get iOS OTA install manifest
    ///
    /// Returns an Apple property-list manifest authorized by the scoped token in the URL.
    #[utoipa::path(get, path = "/install/ios/{token}/manifest.plist", tag = "Artifacts",
        params(("token" = String, Path, description = "Artifact install token")),
        responses(
            (status = 200, description = "Apple OTA installation manifest", body = String, content_type = "application/xml"),
            (status = 401, description = "Invalid or expired token", body = ApiError),
            (status = 404, description = "Artifact not found", body = ApiError),
            (status = 410, description = "Artifact expired", body = ApiError),
            (status = 412, description = "External HTTPS access is not ready", body = ApiError),
            (status = 422, description = "IPA is not install-ready", body = ApiError),
            (status = 500, description = "Install manifest could not be generated", body = ApiError),
        )
    )]
    pub(super) fn get_ios_install_manifest() {}

    /// Get an iOS OTA install manifest from the versioned route
    ///
    /// Returns an Apple property-list manifest authorized by the install token
    /// in the URL.
    #[utoipa::path(get, path = "/v1/artifacts/install/ios/{token}/manifest.plist", tag = "Artifacts",
        params(("token" = String, Path, description = "Artifact install token")),
        responses(
            (status = 200, description = "Apple OTA installation manifest", body = String, content_type = "application/xml"),
            (status = 401, description = "Invalid or expired token", body = ApiError),
            (status = 404, description = "Artifact not found", body = ApiError),
            (status = 410, description = "Artifact expired", body = ApiError),
            (status = 412, description = "External HTTPS access is not ready", body = ApiError),
            (status = 422, description = "IPA is not install-ready", body = ApiError),
            (status = 500, description = "Install manifest could not be generated", body = ApiError),
        )
    )]
    pub(super) fn get_ios_install_manifest_v1() {}

    /// Download an artifact from the install delivery route
    ///
    /// Returns local artifact bytes using the signed path token.
    #[utoipa::path(get, path = "/install/download/{token}", tag = "Artifacts",
        params(
            ("token" = String, Path, description = "Signed local download token"),
        ),
        responses(
            (status = 200, description = "Artifact bytes", body = BinaryPayload, content_type = "application/octet-stream"),
            (status = 404, description = "Artifact not found or token expired", body = ApiError),
            (status = 500, description = "Artifact storage failed", body = ApiError),
        )
    )]
    pub(super) fn download_local_artifact_install() {}

    // ── Scoped Download Tokens (OOR-140) ──

    /// Create scoped download token
    ///
    /// Generates a scoped, time-limited download token for a specific artifact.
    /// The token can be shared with external users who don't have an account.
    #[utoipa::path(post, path = "/v1/artifacts/{artifact_id}/scoped-token", tag = "Scoped Download Tokens",
        params(("artifact_id" = String, Path, description = "Artifact ID")),
        request_body = CreateScopedDownloadTokenRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Scoped download token created", body = CreateScopedDownloadTokenResponse),
            (status = 404, description = "Artifact not found", body = ApiError),
            (status = 410, description = "Artifact expired", body = ApiError),
        )
    )]
    pub(super) fn create_scoped_download_token() {}

    /// List scoped download tokens
    ///
    /// Lists all scoped download tokens for a specific artifact, including expired and revoked ones.
    #[utoipa::path(get, path = "/v1/artifacts/{artifact_id}/scoped-tokens", tag = "Scoped Download Tokens",
        params(("artifact_id" = String, Path, description = "Artifact ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "List of scoped download tokens", body = ListArtifactDownloadTokensResponse),
        )
    )]
    pub(super) fn list_scoped_download_tokens() {}

    /// Revoke scoped download token
    ///
    /// Revokes a scoped download token so it can no longer be used.
    #[utoipa::path(delete, path = "/v1/artifact-tokens/{token_id}", tag = "Scoped Download Tokens",
        params(("token_id" = String, Path, description = "Download token ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Token revoked", body = RevokeArtifactDownloadTokenResponse),
            (status = 404, description = "Token not found", body = ApiError),
        )
    )]
    pub(super) fn revoke_scoped_download_token() {}

    /// Download via scoped token
    ///
    /// Downloads an artifact using a scoped download token. No session auth required —
    /// the token itself is the authorization. For S3/R2 storage, redirects to a presigned URL.
    #[utoipa::path(get, path = "/install/artifact/{token}", tag = "Scoped Download Tokens",
        params(("token" = String, Path, description = "Scoped download token")),
        responses(
            (status = 307, description = "Temporary redirect to presigned download URL"),
            (status = 401, description = "Invalid or expired token", body = ApiError),
            (status = 410, description = "Artifact expired", body = ApiError),
            (status = 500, description = "Artifact delivery failed", body = ApiError),
            (status = 503, description = "Artifact storage is not configured", body = ApiError),
        )
    )]
    pub(super) fn download_via_scoped_token() {}

    /// Download via scoped token from the versioned route
    ///
    /// Resolves a time-limited path token and redirects to the backing storage
    /// URL. The token is the authorization; no session bearer token is used.
    #[utoipa::path(get, path = "/v1/artifacts/dl/{token}", tag = "Scoped Download Tokens",
        params(("token" = String, Path, description = "Scoped download token")),
        responses(
            (status = 307, description = "Temporary redirect to the artifact download URL"),
            (status = 401, description = "Invalid, expired, or consumed token", body = ApiError),
            (status = 410, description = "Artifact expired", body = ApiError),
            (status = 500, description = "Artifact delivery failed", body = ApiError),
            (status = 503, description = "Artifact storage is not configured", body = ApiError),
        )
    )]
    pub(super) fn download_via_scoped_token_v1() {}

    // ── Webhooks ──

    /// GitHub webhook receiver
    ///
    /// Receives push/PR events from GitHub and triggers matching pipelines.
    /// Authenticated via webhook signature verification.
    #[utoipa::path(post, path = "/v1/webhooks/github", tag = "Webhooks",
        params(
            ("X-Hub-Signature-256" = String, Header, description = "GitHub HMAC signature"),
            ("X-GitHub-Delivery" = Option<String>, Header, description = "GitHub delivery identifier"),
            ("X-GitHub-Event" = Option<String>, Header, description = "GitHub event type"),
        ),
        request_body(content = serde_json::Value, description = "GitHub webhook payload", content_type = "application/json"),
        responses(
            (status = 200, description = "Webhook processed", body = WebhookResponse),
            (status = 400, description = "Invalid JSON payload", body = ApiError),
            (status = 401, description = "Invalid signature", body = ApiError),
            (status = 413, description = "Payload exceeds the webhook limit", body = ApiError),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn github_webhook() {}

    /// GitLab webhook receiver
    ///
    /// Receives push/MR events from GitLab and triggers matching pipelines.
    /// Authenticated via webhook secret token.
    #[utoipa::path(post, path = "/v1/webhooks/gitlab", tag = "Webhooks",
        params(
            ("X-Gitlab-Token" = String, Header, description = "GitLab webhook token"),
            ("X-Gitlab-Event-UUID" = Option<String>, Header, description = "GitLab event identifier"),
            ("X-Gitlab-Event" = Option<String>, Header, description = "GitLab event type"),
        ),
        request_body(content = serde_json::Value, description = "GitLab webhook payload", content_type = "application/json"),
        responses(
            (status = 200, description = "Webhook processed", body = WebhookResponse),
            (status = 400, description = "Invalid JSON payload", body = ApiError),
            (status = 401, description = "Invalid token", body = ApiError),
            (status = 413, description = "Payload exceeds the webhook limit", body = ApiError),
            (status = 403, description = "Remote mode required", body = ApiError),
        )
    )]
    pub(super) fn gitlab_webhook() {}

    // ── Audit Logs ──

    /// List audit log entries
    ///
    /// Returns a paginated, filterable list of audit log entries recording
    /// user and system actions. Owner and admin roles only.
    #[utoipa::path(get, path = "/v1/audit-logs", tag = "Audit Logs",
        params(
            ("limit" = Option<i64>, Query, description = "Page size (default 50, max 200)"),
            ("offset" = Option<i64>, Query, description = "Page offset (default 0)"),
            ("actor_id" = Option<String>, Query, description = "Filter by actor user ID, or `system` for entries without an actor"),
            ("token_id" = Option<String>, Query, description = "Filter to entries made through this API token"),
            ("action" = Option<String>, Query, description = "Filter by exact action string"),
            ("q" = Option<String>, Query, description = "Search text matched against the action, the actor, the details, and the names of apps and pipelines"),
            ("category" = Option<AuditLogCategory>, Query, description = "Filter by kind of activity"),
            ("resource_type" = Option<String>, Query, description = "Filter by resource type"),
            ("from_ts" = Option<i64>, Query, description = "Start of time range (unix timestamp)"),
            ("to_ts" = Option<i64>, Query, description = "End of time range (unix timestamp)"),
            ("sort" = Option<String>, Query, description = "Sort by created_at, actor_email, action, or resource_type"),
            ("direction" = Option<String>, Query, description = "Sort direction: asc or desc"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Paginated audit log entries", body = ListAuditLogsResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Insufficient permissions", body = ApiError),
        )
    )]
    pub(super) fn list_audit_logs() {}

    /// Summarize recent audit activity
    ///
    /// Returns the number of audit log entries per calendar day over the
    /// most recent days, with how many people were active and how many
    /// entries record something blocked or failed. Owner and admin roles only.
    #[utoipa::path(get, path = "/v1/audit-logs/activity", tag = "Audit Logs",
        params(
            ("days" = Option<i64>, Query, description = "Days to cover, ending today (default 14, max 90)"),
            ("utc_offset_minutes" = Option<i64>, Query, description = "The caller's offset from UTC in minutes, used to split days (default 0)"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Audit activity per day", body = AuditLogActivityResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 403, description = "Insufficient permissions", body = ApiError),
        )
    )]
    pub(super) fn get_audit_log_activity() {}

    // ── API Tokens ──

    /// List API tokens
    ///
    /// Returns all API tokens visible to the caller. Admins and owners see all
    /// tokens; other roles see only their own.
    #[utoipa::path(get, path = "/v1/api-tokens", tag = "API Tokens",
        params(
            ("q" = Option<String>, Query, description = "Search API tokens"),
            ("sort" = Option<String>, Query, description = "Sort field"),
            ("direction" = Option<String>, Query, description = "Sort direction"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "List of API tokens", body = ListApiTokensResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn list_api_tokens() {}

    /// Create API token
    ///
    /// Creates a new API token. The plaintext token is returned only in this
    /// response and cannot be retrieved again.
    #[utoipa::path(post, path = "/v1/api-tokens", tag = "API Tokens",
        request_body = CreateApiTokenRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Token created", body = CreateApiTokenResponse),
            (status = 400, description = "Invalid request", body = ApiError),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Forbidden or role escalation", body = ApiError),
        )
    )]
    pub(super) fn create_api_token() {}

    /// Revoke API token
    ///
    /// Revokes an API token by ID. Non-admin users can only revoke their own
    /// tokens.
    #[utoipa::path(delete, path = "/v1/api-tokens/{token_id}", tag = "API Tokens",
        params(("token_id" = String, Path, description = "API token ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Token revoked", body = RevokeApiTokenResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
            (status = 404, description = "Token not found", body = ApiError),
        )
    )]
    pub(super) fn revoke_api_token() {}

    // ── Approval Requests ──

    /// List approval requests
    ///
    /// Waiting requests first, then the newest. An API token sees its own
    /// requests; a person sees requests on their own tokens and on apps they
    /// are a member of, and the owner and admins see every request.
    #[utoipa::path(get, path = "/v1/approval-requests", tag = "Approval Requests",
        params(
            ("status" = Option<String>, Query, description = "pending, running, approved, failed, denied, expired or all"),
            ("limit" = Option<i64>, Query, description = "Page size (1-100, default 50)"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Approval requests", body = ListApprovalRequestsResponse),
            (status = 400, description = "Invalid status", body = ApiError),
            (status = 401, description = "Unauthorized", body = ApiError),
        )
    )]
    pub(super) fn list_approval_requests() {}

    /// Get an approval request
    ///
    /// Pending, running, approved (with the call's answer in `result`),
    /// failed, denied or expired. The token that asked may read it.
    #[utoipa::path(get, path = "/v1/approval-requests/{approval_request_id}", tag = "Approval Requests",
        params(("approval_request_id" = String, Path, description = "Approval request ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Approval request", body = ApprovalRequest),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_approval_request() {}

    /// Approve an approval request
    ///
    /// Runs the call once, as the token that asked, and keeps its answer.
    /// Only a signed-in person who could make the call themselves may
    /// approve; API tokens cannot.
    #[utoipa::path(post, path = "/v1/approval-requests/{approval_request_id}/approve", tag = "Approval Requests",
        params(("approval_request_id" = String, Path, description = "Approval request ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Approved; the call ran and `result` holds its answer", body = ApprovalRequest),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "An API token, or a person without the right to make the call", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "No longer pending, or the token was revoked or expired", body = ApiError),
        )
    )]
    pub(super) fn approve_approval_request() {}

    /// Deny an approval request
    ///
    /// The call never runs. A person who could approve it, or the owner of
    /// the token that asked, may deny it.
    #[utoipa::path(post, path = "/v1/approval-requests/{approval_request_id}/deny", tag = "Approval Requests",
        params(("approval_request_id" = String, Path, description = "Approval request ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Denied", body = ApprovalRequest),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Not allowed to decide", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
            (status = 409, description = "No longer pending", body = ApiError),
        )
    )]
    pub(super) fn deny_approval_request() {}

    // ── Notification Channels ──

    /// List notification channels
    ///
    /// Returns all configured notification channels.
    #[utoipa::path(get, path = "/v1/settings/notification-channels", tag = "Notification Channels",
        params(
            ("q" = Option<String>, Query, description = "Search notification channels"),
            ("sort" = Option<String>, Query, description = "Sort field"),
            ("direction" = Option<String>, Query, description = "Sort direction"),
            ("limit" = Option<i64>, Query, description = "Page size"),
            ("offset" = Option<i64>, Query, description = "Page offset"),
        ),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "List of notification channels", body = ListNotificationChannelsResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn list_notification_channels() {}

    /// Create notification channel
    ///
    /// Creates a new webhook or Mattermost notification channel.
    #[utoipa::path(post, path = "/v1/settings/notification-channels", tag = "Notification Channels",
        request_body = CreateNotificationChannelRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Channel created", body = NotificationChannelResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 403, description = "Forbidden", body = ApiError),
        )
    )]
    pub(super) fn create_notification_channel() {}

    /// Get notification channel
    ///
    /// Returns details for a single notification channel.
    #[utoipa::path(get, path = "/v1/settings/notification-channels/{id}", tag = "Notification Channels",
        params(("id" = String, Path, description = "Channel ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Channel details", body = NotificationChannelResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn get_notification_channel() {}

    /// Update notification channel
    ///
    /// Updates an existing notification channel. Omitted fields are preserved.
    #[utoipa::path(put, path = "/v1/settings/notification-channels/{id}", tag = "Notification Channels",
        params(("id" = String, Path, description = "Channel ID")),
        request_body = UpdateNotificationChannelRequest,
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Channel updated", body = NotificationChannelResponse),
            (status = 400, description = "Invalid input", body = ApiError),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn update_notification_channel() {}

    /// Delete notification channel
    ///
    /// Permanently deletes a notification channel and its delivery history.
    #[utoipa::path(delete, path = "/v1/settings/notification-channels/{id}", tag = "Notification Channels",
        params(("id" = String, Path, description = "Channel ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Channel deleted", body = DeleteNotificationChannelResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn delete_notification_channel() {}

    /// Test notification channel
    ///
    /// Sends a test notification to verify the channel is configured correctly.
    #[utoipa::path(post, path = "/v1/settings/notification-channels/{id}/test", tag = "Notification Channels",
        params(("id" = String, Path, description = "Channel ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Test result", body = TestNotificationChannelResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn test_notification_channel() {}

    /// List notification deliveries
    ///
    /// Returns delivery history for a notification channel (most recent 100).
    #[utoipa::path(get, path = "/v1/settings/notification-channels/{id}/deliveries", tag = "Notification Channels",
        params(("id" = String, Path, description = "Channel ID")),
        security(("bearer_auth" = [])),
        responses(
            (status = 200, description = "Delivery history", body = ListNotificationDeliveriesResponse),
            (status = 401, description = "Unauthorized", body = ApiError),
            (status = 404, description = "Not found", body = ApiError),
        )
    )]
    pub(super) fn list_notification_deliveries() {}
}
