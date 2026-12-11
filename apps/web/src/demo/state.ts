import type {
  AiSettings,
  ApiTokenSummary,
  AppStoreConnectionTestResponse,
  AppStorePublishConfig,
  ApprovalRequest,
  Artifact,
  ArtifactStorageSettings,
  AuditLogEntry,
  Build,
  BuildEvent,
  BuildExplanation,
  BuildFeedback,
  BuildLogChunk,
  BuildShare,
  BuildTestResultsResponse,
  DeviceLoginRequestSummary,
  DeviceRegistration,
  ExternalAccessNetworkSettings,
  GooglePlayCredentialsTestResponse,
  GooglePlayPublishConfig,
  InstancePreferences,
  Integration,
  IntegrationInstallation,
  IntegrationRepository,
  LatestInstallLink,
  McpOAuthRequestSummary,
  NotificationChannel,
  NotificationDelivery,
  NotificationPreferences,
  Pipeline,
  PipelineWorkflowSettings,
  Project,
  ProjectRetentionOverride,
  ProjectRole,
  ReleaseFreeze,
  ReleaseHistoryEntry,
  RepositoryWorkflowPreview,
  RetentionCleanupSummary,
  RetentionPolicy,
  Runner,
  SecretSummary,
  SetupStatus,
  SigningIdentity,
  TesterGroup,
  TrustedProxySettingsPublic,
  User,
  UserRole,
  VersionReleaseNotes,
} from '@oore/client/models'
import { demoAiSettings, demoBuildExplanations } from './data/ai-explanations'
import type { JsonObject } from './json'
import { demoArtifacts } from './data/artifacts'
import { demoAuditLogs } from './data/audit-logs'
import { demoApprovalRequests } from './data/approval-requests'
import { demoBuildLogs } from './data/build-logs'
import { demoBuildTests } from './data/build-tests'
import { demoBuildFeedback } from './data/build-feedback'
import { demoBuildEvents, demoBuilds } from './data/builds'
import { demoReleaseNotes } from './data/release-notes'
import {
  demoInstallations,
  demoIntegrations,
  demoRepositories,
} from './data/integrations'
import {
  demoNotificationChannels,
  demoNotificationDeliveries,
} from './data/notification-channels'
import {
  demoEnvironments,
  demoPromotions,
  type DemoEnvironment,
  type DemoPromotion,
} from './data/environments'
import { demoPipelines } from './data/pipelines'
import {
  demoAndroidSigning,
  demoSigningIdentities,
  demoWorkflowSettings,
} from './data/signing-identities'
import {
  demoReleaseHistory,
  demoReleases,
  type DemoRelease,
} from './data/releases'
import {
  demoProjects,
  GITHUB_DEMO_AVATAR_URL,
  GITLAB_DEMO_AVATAR_URL,
} from './data/projects'
import { demoLastCleanup, demoRetentionPolicy } from './data/retention'
import { demoRunners } from './data/runners'
import {
  demoArtifactStorageSettings,
  demoInstancePreferences,
} from './data/settings'
import { demoUsers } from './data/users'
import {
  BUILD_IDS,
  DEMO_AUTH_EXPIRES_AT,
  DEMO_INSTANCE_ID,
  DEMO_USER_EMAIL,
  INTEGRATION_IDS,
  PIPELINE_IDS,
  PROJECT_IDS,
  RUNNER_IDS,
  USER_IDS,
  ago,
} from './seed'

export const DEMO_SHARED_KEY_ID = 'asc-key-example-team'

export interface DemoAppStoreConnectKey {
  id: string
  name: string
  key_id: string
  issuer_id: string
  created_at: number
  updated_at: number
}

export interface DemoPlayConnection {
  service_account_secret: string
  package_name?: string | null
  last_check?: GooglePlayCredentialsTestResponse
  updated_at: number
}

export interface DemoAppStoreConnection {
  key_id: string
  bundle_id?: string | null
  last_check?: AppStoreConnectionTestResponse
  updated_at: number
}

export interface DemoDeviceRegistrationEntry {
  registration: DeviceRegistration
  polls: number
}

/** A stored demo app; per-person and derived fields are added when listed. */
export type DemoProject = Omit<
  Project,
  | 'current_user_role'
  | 'is_favorite'
  | 'last_build_at'
  | 'live_version'
  | 'platforms'
>

export type DemoScenario =
  | 'operating'
  | 'blocked'
  | 'degraded'
  | 'empty'
  | 'setup'

export interface DemoPersona {
  userId: string
  email: string
  displayName: string
  role: UserRole
  token: string
  projectRoles: Partial<Record<string, ProjectRole>>
}

interface DemoOidcSettings {
  configured: boolean
  issuer: string
  clientId: string
  hasClientSecret: boolean
  configuredAt: number
}

export interface DemoState {
  scenario: DemoScenario
  personas: Array<DemoPersona>
  users: Array<User>
  projects: Array<DemoProject>
  /** Apps each user pinned, by user id. */
  favoriteProjects: Partial<Record<string, Array<string>>>
  projectRoles: Partial<Record<string, Record<string, ProjectRole>>>
  pipelines: Array<Pipeline>
  /** Files on each project's default branch. */
  repositoryWorkflows: Partial<Record<string, Array<RepositoryWorkflowPreview>>>
  /** Files only on other branches; a branch missing here does not exist. */
  repositoryWorkflowBranches: Partial<
    Record<string, Record<string, Array<RepositoryWorkflowPreview>>>
  >
  builds: Array<Build>
  /** Release notes, one set per project and app version. */
  releaseNotes: Array<VersionReleaseNotes>
  buildEvents: Partial<Record<string, Array<BuildEvent>>>
  buildLogs: Partial<Record<string, Array<BuildLogChunk>>>
  buildTests: Partial<Record<string, BuildTestResultsResponse>>
  buildFeedback: Partial<Record<string, Array<BuildFeedback>>>
  /** Uploaded screenshot bytes by feedback id; seeded ones are drawn. */
  feedbackScreenshots: Partial<Record<string, Uint8Array<ArrayBuffer>>>
  artifacts: Partial<Record<string, Array<Artifact>>>
  releases: Array<DemoRelease>
  releaseHistory: Partial<Record<string, Array<ReleaseHistoryEntry>>>
  environments: Array<DemoEnvironment>
  promotions: Array<DemoPromotion>
  runners: Array<Runner>
  integrations: Array<Integration>
  installations: Partial<Record<string, Array<IntegrationInstallation>>>
  repositories: Partial<Record<string, Array<IntegrationRepository>>>
  notificationChannels: Array<NotificationChannel>
  notificationDeliveries: Array<NotificationDelivery>
  auditLogs: Array<AuditLogEntry>
  apiTokens: Array<ApiTokenSummary>
  /** Devices waiting at `/device`, keyed by the code they show. */
  deviceLogins: Array<DemoDeviceLogin>
  approvalRequests: Array<ApprovalRequest>
  /** Chat clients waiting at `/connect`, keyed by the id in the link. */
  mcpOAuthRequests: Array<DemoMcpOAuthRequest>
  artifactStorage: ArtifactStorageSettings
  preferences: InstancePreferences
  aiSettings: AiSettings
  buildExplanations: Partial<Record<string, BuildExplanation>>
  externalAccessNetwork: ExternalAccessNetworkSettings
  trustedProxy: TrustedProxySettingsPublic
  oidc: DemoOidcSettings
  retentionPolicy: RetentionPolicy
  lastCleanup: RetentionCleanupSummary | null
  projectRetentionOverrides: Partial<Record<string, ProjectRetentionOverride>>
  setupStatus: SetupStatus
  /** The owner first setup has created, once it has. */
  setupOwnerEmail: string | null
  androidSigning: Partial<Record<string, JsonObject>>
  iosSigning: Partial<Record<string, JsonObject>>
  iosDevices: Partial<Record<string, Array<JsonObject>>>
  /** Project signing libraries; `used_by` is derived when listed. */
  signingIdentities: Array<SigningIdentity>
  /** Per-workflow settings by pipeline id. */
  workflowSettings: Partial<Record<string, Array<PipelineWorkflowSettings>>>
  testerGroups: Map<string, TesterGroup>
  buildShares: Map<string, Array<BuildShare>>
  latestInstallLinks: Map<string, Array<LatestInstallLink>>
  keptBuilds: Set<string>
  deviceRegistrations: Map<string, DemoDeviceRegistrationEntry>
  notificationPreferences: Map<string, NotificationPreferences>
  appStoreConfigs: Map<
    string,
    { config: AppStorePublishConfig; updated_at: number }
  >
  playConnections: Map<string, DemoPlayConnection>
  appStoreConnections: Map<string, DemoAppStoreConnection>
  secrets: Array<SecretSummary>
  playConfigs: Map<
    string,
    { config: GooglePlayPublishConfig; updated_at: number }
  >
  playChecks: Map<string, GooglePlayCredentialsTestResponse>
  releaseFreezes: Map<string, ReleaseFreeze>
  appStoreConnectKeys: Array<DemoAppStoreConnectKey>
}

export const EXTRA_PROJECT_IDS = {
  developerTools: 'proj-demo-devtools-004',
  workflowOnly: 'proj-demo-workflows-005',
} as const

export const EXTRA_PIPELINE_IDS = {
  developerTools: 'pipe-demo-devtools-005',
} as const

export const PAGINATED_PIPELINE_PROJECT_ID = 'proj-demo-generated-023'

export const EXTRA_BUILD_IDS = {
  scheduled: 'build-demo-scheduled-001',
  assigned: 'build-demo-assigned-001',
  expired: 'build-demo-expired-001',
  policyBlocked: 'build-demo-policy-blocked-001',
} as const

const BASE_PERSONAS: Array<DemoPersona> = [
  {
    userId: USER_IDS.owner,
    email: 'demo+owner@oore.build',
    displayName: 'Alex Chen',
    role: 'owner',
    token: 'demo-session-token-owner',
    projectRoles: {
      [PROJECT_IDS.flutterShop]: 'maintainer',
      [PROJECT_IDS.internalAdmin]: 'maintainer',
      [PROJECT_IDS.nativePayments]: 'maintainer',
    },
  },
  {
    userId: USER_IDS.admin,
    email: 'demo+admin@oore.build',
    displayName: 'Jamie Park',
    role: 'admin',
    token: 'demo-session-token-admin',
    projectRoles: {
      [PROJECT_IDS.flutterShop]: 'maintainer',
      [PROJECT_IDS.internalAdmin]: 'maintainer',
      [PROJECT_IDS.nativePayments]: 'maintainer',
    },
  },
  {
    userId: USER_IDS.developer,
    email: 'demo+developer@oore.build',
    displayName: 'Morgan Lee',
    role: 'developer',
    token: 'demo-session-token-developer',
    projectRoles: {
      [PROJECT_IDS.flutterShop]: 'maintainer',
      [EXTRA_PROJECT_IDS.developerTools]: 'developer',
      // Can change workflow settings but not which builds wait for approval.
      [PROJECT_IDS.nativePayments]: 'developer',
    },
  },
  {
    userId: USER_IDS.qaViewer,
    email: 'demo+qa@oore.build',
    displayName: 'Taylor Ruiz',
    role: 'qa_viewer',
    token: 'demo-session-token-qa',
    projectRoles: {
      [PROJECT_IDS.flutterShop]: 'viewer',
      [PROJECT_IDS.nativePayments]: 'viewer',
    },
  },
]

export const DEMO_PERSONAS = BASE_PERSONAS

function clone<T>(value: T): T {
  return structuredClone(value)
}

/**
 * The apps that fill the list past its first page, so paging, search and
 * sorting have something believable to show.
 */
const GENERATED_APPS: ReadonlyArray<readonly [name: string, about: string]> = [
  ['Rider', 'Customer app for booking and tracking rides'],
  ['Driver', 'Driver app with trips, earnings and navigation'],
  ['Kitchen Display', 'Order screen for restaurant kitchens'],
  ['Merchant', 'Store owners manage menus, orders and payouts'],
  ['Loyalty', 'Points, rewards and member offers'],
  ['Warehouse Scanner', 'Barcode scanning for picking and stock counts'],
  ['Field Sales', 'Visits, quotes and orders for the sales team'],
  ['Support Chat', 'In-app chat with the support desk'],
  ['Fleet Tracker', 'Live vehicle positions for dispatchers'],
  ['Point of Sale', 'Tablet checkout for stores'],
  ['Courier', 'Pickup and delivery runs for couriers'],
  ['Inventory', 'Stock levels and transfers across stores'],
  ['Onboarding', 'Sign-up and identity checks for new partners'],
  ['Kiosk', 'Self-service ordering on a fixed tablet'],
  ['Wallet', 'Balance, top-ups and payment methods'],
  ['Partner Portal', 'Reports and settings for partner businesses'],
  ['Bookings', 'Appointments and table reservations'],
  ['Returns', 'Refunds and returned items'],
  ['Staff Rota', 'Shifts, swaps and time off'],
]

/** The first generated app is number 6: five demo apps come before it. */
const FIRST_GENERATED = 6

function generatedApp(number: number) {
  return GENERATED_APPS[number - FIRST_GENERATED]
}

/** The repository behind a demo app, named after it. */
function generatedRepositoryName(number: number): string {
  if (number === 4) return 'acme-corp/developer-tools'
  if (number === 5) return 'acme-corp/workflow-discovery'
  const app = generatedApp(number)
  if (!app) return `acme-corp/service-${String(number).padStart(3, '0')}`
  return `acme-corp/${app[0].toLowerCase().replaceAll(' ', '-')}`
}

function makeGeneratedRepositories(): Array<IntegrationRepository> {
  return Array.from({ length: 52 }, (_, index) => {
    const number = index + 4
    const suffix = String(number).padStart(3, '0')
    return {
      id: `repo-${suffix}`,
      installation_id: 'install-001',
      external_id: String(1_000 + number),
      full_name: generatedRepositoryName(number),
      default_branch: number % 3 === 0 ? 'develop' : 'main',
      is_private: number % 4 !== 0,
      allow_direct_macos_runner: number % 5 !== 0,
      created_at: ago(86400 * (40 - (number % 20))),
      updated_at: ago(3600 * number),
    }
  })
}

/** A valid discovered config file for demo repositories. */
function demoWorkflowFile(
  path: string,
  platforms: Array<'android' | 'ios'>,
  workflows: Array<string> = [],
): RepositoryWorkflowPreview {
  return {
    path,
    valid: true,
    errors: [],
    workflows,
    execution: {
      platforms,
      flutter_version: '3.24.3',
      commands: { pre_build: ['flutter pub get'], build: [], post_build: [] },
      isolation: 'host',
      platform_build_args: { android: [], ios: [], macos: [] },
      platform_commands: {},
      env_keys: [],
      artifact_patterns: ['build/app/outputs/flutter-apk/*.apk'],
    },
  }
}

function makeGeneratedProjects(): Array<DemoProject> {
  return GENERATED_APPS.map(([name, about], index) => {
    const number = index + FIRST_GENERATED
    const suffix = String(number).padStart(3, '0')
    const hasSource = number !== 24
    return {
      id: `proj-demo-generated-${suffix}`,
      name,
      description: about,
      repository_id: hasSource ? `repo-${suffix}` : undefined,
      repository_full_name: hasSource
        ? generatedRepositoryName(number)
        : undefined,
      repository_avatar_url:
        number % 2 === 0 ? GITHUB_DEMO_AVATAR_URL : GITLAB_DEMO_AVATAR_URL,
      default_branch: number % 3 === 0 ? 'develop' : 'main',
      settings: {},
      auto_add_pipelines: false,
      created_by: USER_IDS.owner,
      created_at: ago(86400 * number),
      updated_at: ago(3600 * number),
    }
  })
}

function makeExtraProjects(): Array<DemoProject> {
  return [
    {
      id: EXTRA_PROJECT_IDS.developerTools,
      name: 'DeveloperTools',
      description:
        'Developer-owned tooling with project-level developer access',
      repository_id: 'repo-004',
      repository_full_name: generatedRepositoryName(4),
      repository_avatar_url: GITHUB_DEMO_AVATAR_URL,
      default_branch: 'main',
      settings: {},
      auto_add_pipelines: false,
      created_by: USER_IDS.developer,
      created_at: ago(86400 * 12),
      updated_at: ago(3600 * 6),
    },
    {
      id: EXTRA_PROJECT_IDS.workflowOnly,
      name: 'WorkflowDiscovery',
      description: 'Linked repository waiting for its first imported workflow',
      repository_id: 'repo-005',
      repository_full_name: generatedRepositoryName(5),
      repository_avatar_url: GITLAB_DEMO_AVATAR_URL,
      default_branch: 'main',
      settings: {},
      auto_add_pipelines: true,
      created_by: USER_IDS.owner,
      created_at: ago(86400 * 8),
      updated_at: ago(3600 * 2),
    },
  ]
}

function makeDeveloperPipeline(): Pipeline {
  return {
    id: EXTRA_PIPELINE_IDS.developerTools,
    project_id: EXTRA_PROJECT_IDS.developerTools,
    name: 'Tooling Checks',
    config_path: '.oore/tooling.yaml',
    config_path_explicit: true,
    execution_config: {
      platforms: ['android'],
      flutter_version: '3.24.3',
      commands: {
        pre_build: ['flutter pub get'],
        build: ['flutter test'],
        post_build: [],
      },
      artifact_patterns: ['build/reports/**'],
    },
    trigger_config: { events: ['push'], branches: ['main'] },
    concurrency: { cancel_previous: true, max_concurrent: 1 },
    timeout_minutes: 60,
    approval: { required: false, events: [] },
    size_budget: { mode: 'warn', rules: [] },
    enabled: true,
    created_at: ago(86400 * 10),
    updated_at: ago(3600 * 4),
  }
}

function makePaginatedPipelines(): Array<Pipeline> {
  const groups = [
    { name: 'Android smoke', count: 8, platform: 'android' },
    { name: 'iOS regression', count: 8, platform: 'ios' },
    { name: 'Release candidate', count: 9, platform: 'android' },
  ] as const

  return groups.flatMap((group, groupIndex) =>
    Array.from({ length: group.count }, (_, index) => {
      const number = String(index + 1).padStart(2, '0')
      const sequence = groupIndex * 10 + index
      return {
        id: `pipe-demo-paginated-${groupIndex + 1}-${number}`,
        project_id: PAGINATED_PIPELINE_PROJECT_ID,
        name: `${group.name} ${number}`,
        config_path: `.oore/${group.name.toLowerCase().replaceAll(' ', '-')}-${number}.yaml`,
        config_path_explicit: true,
        execution_config: {
          platforms: [group.platform],
          flutter_version: '3.24.3',
          commands: {
            pre_build: ['flutter pub get'],
            build: ['flutter test'],
            post_build: [],
          },
          artifact_patterns: ['build/reports/**'],
        },
        trigger_config: { events: ['push'], branches: ['main'] },
        concurrency: { cancel_previous: true, max_concurrent: 1 },
        timeout_minutes: 60,
        approval: { required: false, events: [] },
        size_budget: { mode: 'warn', rules: [] },
        enabled: true,
        created_at: ago(86400 * (30 - sequence)),
        updated_at: ago(3600 * (30 - sequence)),
      } satisfies Pipeline
    }),
  )
}

function makeExtraBuilds(): Array<Build> {
  const common = {
    project_id: EXTRA_PROJECT_IDS.developerTools,
    pipeline_id: EXTRA_PIPELINE_IDS.developerTools,
    branch: 'main',
    config_snapshot: {},
  }
  return [
    {
      ...common,
      id: EXTRA_BUILD_IDS.scheduled,
      build_number: 12,
      status: 'scheduled',
      trigger_type: 'schedule',
      queued_at: ago(900),
      created_at: ago(900),
      updated_at: ago(900),
    },
    {
      ...common,
      id: EXTRA_BUILD_IDS.assigned,
      build_number: 11,
      status: 'assigned',
      trigger_type: 'api',
      runner_id: 'runner-demo-busy-003',
      queued_at: ago(1800),
      created_at: ago(1800),
      updated_at: ago(1200),
    },
    {
      ...common,
      id: EXTRA_BUILD_IDS.expired,
      build_number: 10,
      status: 'expired',
      trigger_type: 'schedule',
      queued_at: ago(86400 * 2),
      finished_at: ago(86400),
      created_at: ago(86400 * 2),
      updated_at: ago(86400),
    },
    {
      id: EXTRA_BUILD_IDS.policyBlocked,
      project_id: PROJECT_IDS.internalAdmin,
      pipeline_id: PIPELINE_IDS.adminAndroid,
      build_number: 90,
      status: 'queued',
      trigger_type: 'api',
      branch: 'develop',
      config_snapshot: {},
      runner_policy_block_reason: 'repository_unavailable',
      queued_at: ago(600),
      created_at: ago(600),
      updated_at: ago(600),
    },
  ]
}

export type DemoDeviceLogin = Omit<
  DeviceLoginRequestSummary,
  'role' | 'available_abilities'
>

function makeDeviceLogins(): Array<DemoDeviceLogin> {
  return [
    {
      user_code: 'ABCD-EFGH',
      client_name: 'oore CLI on build-box',
      requester_ip: '203.0.113.24',
      requester_user_agent: 'oore/0.1.60 (linux; x86_64)',
      created_at: ago(40),
      expires_at: ago(40 - 600),
      status: 'pending',
    },
    {
      user_code: 'BCDF-GHJK',
      client_name: 'oore CLI on ci-runner-3',
      requester_ip: '198.51.100.7',
      requester_user_agent: 'oore/0.1.60 (linux; aarch64)',
      created_at: ago(95),
      expires_at: ago(95 - 600),
      status: 'pending',
    },
  ]
}

export type DemoMcpOAuthRequest = Omit<
  McpOAuthRequestSummary,
  'role' | 'available_abilities'
> & { request: string; state: string }

function makeMcpOAuthRequests(): Array<DemoMcpOAuthRequest> {
  return [
    {
      request: 'demo-chat',
      client_id: 'https://chat.example.com/oauth/client-metadata.json',
      client_host: 'chat.example.com',
      client_name: 'Example Chat',
      client_uri: 'https://chat.example.com/',
      logo_uri: null,
      redirect_uri: 'https://chat.example.com/api/mcp/auth_callback',
      redirect_host: 'chat.example.com',
      redirect_is_local: false,
      requested_abilities: ['read', 'build'],
      requester_ip: '203.0.113.80',
      created_at: ago(30),
      expires_at: ago(30 - 600),
      status: 'pending',
      state: 'demo-state',
    },
    {
      request: 'demo-local',
      client_id: 'https://tools.example.dev/mcp/client.json',
      client_host: 'tools.example.dev',
      client_name: 'Example Desktop Agent',
      client_uri: null,
      logo_uri: null,
      redirect_uri: 'http://127.0.0.1:33418/callback',
      redirect_host: '127.0.0.1:33418',
      redirect_is_local: true,
      requested_abilities: ['read', 'build', 'release_operate'],
      requester_ip: '198.51.100.12',
      created_at: ago(70),
      expires_at: ago(70 - 600),
      status: 'pending',
      state: 'demo-state',
    },
  ]
}

function makeApiTokens(): Array<ApiTokenSummary> {
  return [
    {
      id: 'token-demo-mcp-001',
      name: 'Example Chat (MCP)',
      prefix: 'oore_chat7e21',
      role: 'owner',
      created_by: USER_IDS.owner,
      created_by_email: 'demo+owner@oore.build',
      created_at: ago(86400 * 2),
      expires_at: ago(-86400 * 88),
      last_used_at: ago(60 * 25),
      is_expired: false,
      is_revoked: false,
      abilities: ['read', 'build'],
      abilities_chosen: true,
      project_ids: [],
    },
    {
      id: 'token-demo-svc-001',
      name: 'GitHub Actions',
      prefix: 'oore_gha7c02f',
      role: 'developer',
      created_by: USER_IDS.deployBot,
      created_by_email: 'deploy-bot',
      service_account: true,
      issued_by_email: 'demo+admin@oore.build',
      created_at: ago(86400 * 4 + 3600 * 2),
      expires_at: ago(-86400 * 86),
      last_used_at: ago(60 * 25),
      is_expired: false,
      is_revoked: false,
      abilities: ['read', 'build'],
      abilities_chosen: true,
      project_ids: [PROJECT_IDS.flutterShop],
    },
    {
      id: 'token-demo-001',
      name: 'Production deploys',
      prefix: 'oore_prod4a1c',
      role: 'developer',
      created_by: USER_IDS.owner,
      created_by_email: 'demo+owner@oore.build',
      created_at: ago(86400 * 48),
      expires_at: null,
      last_used_at: ago(60 * 8),
      is_expired: false,
      is_revoked: false,
      abilities: ['read', 'build', 'release_operate', 'manage'],
      abilities_chosen: false,
      project_ids: [],
    },
    {
      id: 'token-demo-002',
      name: 'Release automation',
      prefix: 'oore_rel8b20e',
      role: 'admin',
      created_by: USER_IDS.admin,
      created_by_email: 'demo+admin@oore.build',
      created_at: ago(86400 * 21),
      expires_at: ago(-86400 * 30),
      last_used_at: ago(3600 * 3),
      is_expired: false,
      is_revoked: false,
      abilities: ['read', 'build', 'release_operate', 'release_manage'],
      abilities_chosen: true,
      approval_abilities: ['release_manage'],
      project_ids: [PROJECT_IDS.flutterShop],
    },
    {
      id: 'token-demo-003',
      name: 'Local CLI',
      prefix: 'oore_cli53f9d',
      role: 'developer',
      created_by: USER_IDS.developer,
      created_by_email: 'demo+developer@oore.build',
      created_at: ago(86400 * 7),
      expires_at: null,
      last_used_at: ago(3600 * 18),
      is_expired: false,
      is_revoked: false,
      abilities: ['read', 'build'],
      abilities_chosen: true,
      approval_abilities: ['build'],
      project_ids: [],
    },
    {
      id: 'token-demo-004',
      name: 'Old build agent',
      prefix: 'oore_old0c77a',
      role: 'developer',
      created_by: USER_IDS.developer,
      created_by_email: 'demo+developer@oore.build',
      created_at: ago(86400 * 120),
      expires_at: ago(86400 * 30),
      last_used_at: ago(86400 * 31),
      is_expired: true,
      is_revoked: false,
      abilities: ['read', 'build', 'release_operate', 'manage'],
      abilities_chosen: false,
      project_ids: [],
    },
    {
      id: 'token-demo-005',
      name: 'Retired integration',
      prefix: 'oore_ret19e4b',
      role: 'qa_viewer',
      created_by: USER_IDS.owner,
      created_by_email: 'demo+owner@oore.build',
      created_at: ago(86400 * 180),
      expires_at: null,
      last_used_at: ago(86400 * 90),
      is_expired: false,
      is_revoked: true,
      abilities: ['read'],
      abilities_chosen: false,
      project_ids: [],
    },
  ]
}

interface DemoUserProjectRoles {
  [userId: string]: ProjectRole
}

interface DemoProjectRoles {
  [projectId: string]: DemoUserProjectRoles
}

function makeProjectRoles(personas: Array<DemoPersona>): DemoProjectRoles {
  const roles: DemoProjectRoles = {}
  for (const persona of personas) {
    for (const [projectId, role] of Object.entries(persona.projectRoles)) {
      if (!role) continue
      roles[projectId] ??= {}
      roles[projectId][persona.userId] = role
    }
  }
  return roles
}

export function createDemoState(
  scenario: DemoScenario = 'operating',
): DemoState {
  const empty = scenario === 'empty' || scenario === 'setup'
  const personas = clone(BASE_PERSONAS)
  const users = [
    ...clone(demoUsers),
    {
      id: 'usr-demo-disabled-006',
      email: 'demo+disabled@oore.build',
      display_name: 'Riley Disabled',
      role: 'developer' as const,
      status: 'disabled' as const,
      created_at: ago(86400 * 45),
      updated_at: ago(86400 * 4),
    },
  ]

  const member = (userId: string) => {
    const user = users.find((candidate) => candidate.id === userId)
    return user
      ? { user_id: user.id, email: user.email, name: user.display_name }
      : null
  }
  const members = (userIds: Array<string>) =>
    userIds.flatMap((id) => member(id) ?? [])

  const projects: Array<DemoProject> = empty
    ? []
    : [
        ...clone(demoProjects).map((project) => ({
          ...project,
          repository_id: project.repository_id?.split(':').at(-1),
        })),
        ...makeExtraProjects(),
        ...makeGeneratedProjects(),
      ]
  const pipelines: Array<Pipeline> = empty
    ? []
    : [
        ...clone(demoPipelines),
        makeDeveloperPipeline(),
        ...makePaginatedPipelines(),
      ]
  const builds: Array<Build> = empty
    ? []
    : [...clone(demoBuilds), ...makeExtraBuilds()]
  const repositories = empty ? {} : clone(demoRepositories)
  if (!empty) {
    repositories[INTEGRATION_IDS.github] = [
      ...(repositories[INTEGRATION_IDS.github] ?? []),
      ...makeGeneratedRepositories(),
    ]
  }

  // A Complete profile install enrolls this Mac as the first runner.
  const runners: Array<Runner> =
    scenario === 'setup'
      ? []
      : scenario === 'empty'
        ? demoRunners.slice(1, 2).map((runner) => ({
            ...clone(runner),
            name: 'this-mac',
            status: 'online' as const,
            last_heartbeat_at: ago(10),
          }))
        : [
            ...clone(demoRunners),
            {
              id: 'runner-demo-busy-003',
              name: 'mac-studio-busy',
              status: 'busy',
              capabilities: { os: 'macOS', arch: 'arm64', xcode: '15.4' },
              labels: ['arm64', 'macos', 'macos-14', 'xcode-15'],
              custom_labels: [],
              metrics: {
                cpu_percent: 97,
                memory_used_bytes: 27 * 1024 ** 3,
                memory_total_bytes: 32 * 1024 ** 3,
                disk_free_bytes: 14 * 1024 ** 3,
                disk_total_bytes: 494 * 1024 ** 3,
                cache_bytes: 61 * 1024 ** 3,
                collected_at: ago(8),
              },
              disk_pressure: 'warning',
              last_heartbeat_at: ago(8),
              registered_by: USER_IDS.admin,
              created_at: ago(86400 * 30),
              updated_at: ago(8),
            },
            {
              id: 'runner-demo-draining-004',
              name: 'mac-mini-draining',
              status: 'draining',
              capabilities: { os: 'macOS', arch: 'arm64', xcode: '15.4' },
              labels: ['arm64', 'macos', 'macos-14', 'xcode-15'],
              custom_labels: [],
              metrics: {
                cpu_percent: 12,
                memory_used_bytes: 6 * 1024 ** 3,
                memory_total_bytes: 16 * 1024 ** 3,
                disk_free_bytes: 188 * 1024 ** 3,
                disk_total_bytes: 494 * 1024 ** 3,
                cache_bytes: 44 * 1024 ** 3,
                collected_at: ago(20),
              },
              last_heartbeat_at: ago(20),
              registered_by: USER_IDS.owner,
              created_at: ago(86400 * 25),
              updated_at: ago(20),
            },
          ]

  const notificationChannels: Array<NotificationChannel> = empty
    ? []
    : [
        ...clone(demoNotificationChannels),
        {
          id: 'notif-demo-disabled-004',
          name: 'Paused release webhook',
          channel_type: 'webhook' as const,
          enabled: false,
          events: ['succeeded'],
          has_url: true,
          has_secret: false,
          has_smtp_config: false,
          slack_mentions: [],
          created_by: USER_IDS.admin,
          created_at: ago(86400 * 20),
          updated_at: ago(86400 * 5),
        },
      ]
  const notificationDeliveries: Array<NotificationDelivery> = empty
    ? []
    : [
        ...clone(demoNotificationDeliveries),
        {
          id: 'delivery-demo-pending-006',
          channel_id: notificationChannels[0].id,
          build_id: EXTRA_BUILD_IDS.scheduled,
          event_type: 'timed_out',
          status: 'pending' as const,
          attempt_count: 0,
          created_at: ago(120),
        },
      ]
  const artifacts = empty ? {} : clone(demoArtifacts)
  if (!empty) {
    artifacts[BUILD_IDS.succeeded1] = [
      ...(artifacts[BUILD_IDS.succeeded1] ?? []),
      {
        id: 'art-demo-app-008',
        build_id: BUILD_IDS.succeeded1,
        name: 'FlutterShop.app',
        artifact_type: 'app',
        file_path: 'build/macos/Build/Products/Release/FlutterShop.app',
        file_size: 72_351_744,
        metadata: { platform: 'macos' },
        state: 'available',
        created_at: ago(7000),
      },
      {
        id: 'art-demo-generic-009',
        build_id: BUILD_IDS.succeeded1,
        name: 'coverage-report.zip',
        artifact_type: 'generic',
        file_path: 'build/reports/coverage-report.zip',
        file_size: 1_572_864,
        checksum: 'sha256:demo-coverage',
        metadata: { report: 'coverage' },
        state: 'available',
        created_at: ago(6990),
      },
    ]
  }

  const DAY = 86_400
  const PLAY_EMAIL = 'oore-publisher@oore-demo.iam.gserviceaccount.com'
  const NOT_INVITED = 'build.oore.demo.payments'
  const testerGroups = new Map<string, TesterGroup>()
  const buildShares = new Map<string, Array<BuildShare>>()
  const appStoreConfigs = new Map<
    string,
    { config: AppStorePublishConfig; updated_at: number }
  >()
  const playConnections = new Map<string, DemoPlayConnection>()
  const appStoreConnections = new Map<string, DemoAppStoreConnection>()
  const playConfigs = new Map<
    string,
    { config: GooglePlayPublishConfig; updated_at: number }
  >()
  const playChecks = new Map<string, GooglePlayCredentialsTestResponse>()

  if (!empty) {
    testerGroups.set('tg-demo-qa', {
      id: 'tg-demo-qa',
      name: 'QA team',
      members: members([USER_IDS.qaViewer, USER_IDS.developer, USER_IDS.admin]),
      created_at: ago(DAY * 20),
      updated_at: ago(DAY * 3),
    })
    testerGroups.set('tg-demo-design', {
      id: 'tg-demo-design',
      name: 'Design review',
      members: members([USER_IDS.owner, USER_IDS.qaViewer]),
      created_at: ago(DAY * 12),
      updated_at: ago(DAY * 12),
    })
    buildShares.set(BUILD_IDS.succeeded1, [
      {
        id: 'share-demo-001',
        build_id: BUILD_IDS.succeeded1,
        group_id: 'tg-demo-qa',
        group_name: 'QA team',
        message: 'Check the new checkout and saved addresses.',
        sent_by_email: 'demo+developer@oore.build',
        sent_at: ago(7200),
        recipients: members([
          USER_IDS.qaViewer,
          USER_IDS.developer,
          USER_IDS.admin,
        ]).map((recipient, index) => ({
          ...recipient,
          installed_at: index < 2 ? ago(6000 - index * 1500) : null,
          no_access: false,
        })),
      },
    ])
    appStoreConfigs.set(PIPELINE_IDS.paymentsAll, {
      config: {
        enabled: true,
        destination: 'testflight',
        testflight_groups: ['Internal QA', 'Payments beta'],
        release_notes: [
          {
            locale: 'en-US',
            whats_new: 'Checks the new card entry flow and saved cards.',
          },
        ],
        uses_non_exempt_encryption: false,
        submit_for_review: false,
        phased_release: false,
      },
      updated_at: ago(DAY * 2),
    })
    playConnections.set(PROJECT_IDS.flutterShop, {
      service_account_secret: 'PLAY_SERVICE_ACCOUNT',
      package_name: 'build.oore.demo.shop',
      last_check: {
        ok: true,
        service_account_secret: 'PLAY_SERVICE_ACCOUNT',
        message: `${PLAY_EMAIL} can publish build.oore.demo.shop on Google Play.`,
        package_name: 'build.oore.demo.shop',
        service_account_email: PLAY_EMAIL,
        checked_at: ago(2 * 3_600),
      },
      updated_at: ago(5 * DAY),
    })
    // Google refuses this one: the service account was never invited.
    playConnections.set(PROJECT_IDS.nativePayments, {
      service_account_secret: 'PLAY_SERVICE_ACCOUNT',
      package_name: NOT_INVITED,
      last_check: {
        ok: false,
        service_account_secret: 'PLAY_SERVICE_ACCOUNT',
        message: `${PLAY_EMAIL} is not invited for ${NOT_INVITED} in Play Console.`,
        package_name: NOT_INVITED,
        service_account_email: PLAY_EMAIL,
        checked_at: ago(26 * 3_600),
      },
      updated_at: ago(2 * DAY),
    })
    appStoreConnections.set(PROJECT_IDS.flutterShop, {
      key_id: DEMO_SHARED_KEY_ID,
      bundle_id: 'build.oore.demo.shop',
      last_check: {
        ok: true,
        message:
          'Key T8K2L4M6NP can reach build.oore.demo.shop in App Store Connect.',
        bundle_id: 'build.oore.demo.shop',
        checked_at: ago(3 * 3_600),
      },
      updated_at: ago(5 * DAY),
    })
    playConfigs.set(PIPELINE_IDS.shopAndroid, {
      config: {
        enabled: true,
        // Follows the app's Google Play connection.
        service_account_secret: '',
        track: 'production',
        rollout_percent: 5,
        draft: false,
        release_notes: 'changelog',
        release_notes_locale: 'en-US',
        upload_mapping: true,
      },
      updated_at: ago(5 * DAY),
    })
    playChecks.set(PIPELINE_IDS.shopAndroid, {
      ok: true,
      service_account_secret: 'PLAY_SERVICE_ACCOUNT',
      message: `${PLAY_EMAIL} can publish build.oore.demo.shop on Google Play.`,
      package_name: 'build.oore.demo.shop',
      service_account_email: PLAY_EMAIL,
      checked_at: ago(2 * 3_600),
    })
  }

  const secrets: Array<SecretSummary> = [
    {
      name: 'SENTRY_AUTH_TOKEN',
      scope: 'instance',
      created_at: ago(30 * DAY),
      updated_at: ago(12 * DAY),
    },
    {
      // The shared Google Play service account, shown under store keys.
      name: 'PLAY_SERVICE_ACCOUNT',
      scope: 'instance',
      created_at: ago(40 * DAY),
      updated_at: ago(40 * DAY),
    },
    ...(empty
      ? []
      : [
          {
            name: 'PLAY_SERVICE_ACCOUNT',
            scope: 'project' as const,
            project_id: PROJECT_IDS.flutterShop,
            created_at: ago(9 * DAY),
            updated_at: ago(9 * DAY),
          },
          {
            name: 'SENTRY_AUTH_TOKEN',
            scope: 'pipeline' as const,
            project_id: PROJECT_IDS.flutterShop,
            pipeline_id: PIPELINE_IDS.shopAndroid,
            created_at: ago(2 * DAY),
            updated_at: ago(3_600),
          },
        ]),
  ]

  const state: DemoState = {
    scenario,
    personas,
    users,
    projects,
    favoriteProjects: empty
      ? {}
      : { [USER_IDS.owner]: [PROJECT_IDS.flutterShop] },
    projectRoles: empty ? {} : makeProjectRoles(personas),
    pipelines,
    repositoryWorkflows: empty
      ? {}
      : {
          [EXTRA_PROJECT_IDS.workflowOnly]: [
            {
              path: '.oore/release.yaml',
              valid: true,
              errors: [],
              execution: {
                platforms: ['android', 'ios'],
                flutter_version: '3.24.3',
                commands: {
                  pre_build: ['flutter pub get'],
                  build: [],
                  post_build: [],
                },
                isolation: 'host',
                platform_build_args: { android: [], ios: [], macos: [] },
                platform_commands: {},
                env_keys: [],
                artifact_patterns: [
                  'build/app/outputs/**/*.apk',
                  'build/ios/**/*.ipa',
                ],
              },
              workflows: [],
            },
            {
              path: '.oore/invalid.yaml',
              valid: false,
              errors: [
                'execution.platforms must contain at least one platform',
              ],
              workflows: [],
            },
          ],
          // A root `.oore.<name>.yaml` beside a version 1 file in `.oore/`.
          [PROJECT_IDS.flutterShop]: [
            {
              path: '.oore.release.yaml',
              valid: true,
              errors: [],
              workflows: ['beta', 'production'],
              execution: {
                platforms: ['android', 'ios'],
                flutter_version: '3.24.3',
                commands: {
                  pre_build: ['flutter pub get'],
                  build: [],
                  post_build: [],
                },
                isolation: 'vm',
                platform_build_args: { android: [], ios: [], macos: [] },
                platform_commands: {
                  android: 'flutter build appbundle --release',
                  ios: 'flutter build ipa --release',
                },
                env_keys: ['SENTRY_DSN'],
                artifact_patterns: [
                  'build/app/outputs/bundle/release/*.aab',
                  'build/ios/ipa/*.ipa',
                ],
              },
            },
            {
              path: '.oore/android-release.yaml',
              valid: true,
              errors: [],
              workflows: [],
              execution: {
                platforms: ['android'],
                flutter_version: '3.24.3',
                commands: {
                  pre_build: ['flutter pub get'],
                  build: [],
                  post_build: [],
                },
                isolation: 'host',
                platform_build_args: { android: [], ios: [], macos: [] },
                platform_commands: {},
                env_keys: [],
                artifact_patterns: ['build/app/outputs/flutter-apk/*.apk'],
              },
            },
            // No pipeline builds from these yet: Found in repository lists them.
            demoWorkflowFile('.oore.nightly.yaml', ['android', 'ios']),
            demoWorkflowFile(
              '.oore/qa/smoke.yml',
              ['android'],
              ['smoke', 'full'],
            ),
          ],
          // Only found when its path is typed: discovery lists `.oore*` files.
          [PROJECT_IDS.internalAdmin]: [
            {
              path: 'ci/oore.yaml',
              valid: true,
              errors: [],
              workflows: ['debug', 'staging'],
              execution: {
                platforms: ['android'],
                flutter_version: null,
                commands: {
                  pre_build: ['flutter pub get'],
                  build: [],
                  post_build: [],
                },
                isolation: 'host',
                platform_build_args: { android: [], ios: [], macos: [] },
                platform_commands: { android: 'flutter build apk --debug' },
                env_keys: [],
                artifact_patterns: ['build/app/outputs/flutter-apk/*.apk'],
              },
            },
          ],
          [PROJECT_IDS.nativePayments]: [
            {
              path: '.oore/release.yaml',
              valid: true,
              errors: [],
              workflows: ['adhoc', 'release', 'nightly'],
              execution: {
                platforms: ['android', 'ios'],
                flutter_version: '3.24.3',
                commands: {
                  pre_build: ['flutter pub get', 'flutter analyze'],
                  build: [],
                  post_build: ['flutter test'],
                },
                isolation: 'host',
                platform_build_args: { android: [], ios: [], macos: [] },
                platform_commands: {
                  android: 'flutter build apk --release',
                  ios: 'flutter build ipa --release',
                },
                env_keys: ['PAYMENT_ENV'],
                artifact_patterns: [
                  'build/app/outputs/flutter-apk/*.apk',
                  'build/ios/ipa/*.ipa',
                ],
              },
            },
          ],
        },
    repositoryWorkflowBranches: empty
      ? {}
      : {
          // The iOS file was committed to develop and not merged yet.
          [PROJECT_IDS.flutterShop]: {
            develop: [
              {
                path: '.oore/ios-release.yaml',
                valid: true,
                errors: [],
                workflows: ['testflight', 'app-store'],
                execution: {
                  platforms: ['ios'],
                  flutter_version: '3.24.3',
                  commands: {
                    pre_build: ['flutter pub get'],
                    build: [],
                    post_build: [],
                  },
                  isolation: 'vm',
                  platform_build_args: { android: [], ios: [], macos: [] },
                  platform_commands: { ios: 'flutter build ipa --release' },
                  env_keys: [],
                  artifact_patterns: ['build/ios/ipa/*.ipa'],
                },
              },
            ],
          },
        },
    builds,
    buildEvents: empty ? {} : clone(demoBuildEvents),
    releaseNotes: empty ? [] : clone(demoReleaseNotes),
    releases: empty ? [] : clone(demoReleases),
    releaseHistory: empty ? {} : clone(demoReleaseHistory),
    environments: empty ? [] : clone(demoEnvironments),
    promotions: empty ? [] : clone(demoPromotions),
    buildLogs: empty ? {} : clone(demoBuildLogs),
    buildTests: empty ? {} : clone(demoBuildTests),
    buildFeedback: empty ? {} : clone(demoBuildFeedback),
    feedbackScreenshots: {},
    artifacts,
    runners,
    integrations: empty ? [] : clone(demoIntegrations),
    installations: empty ? {} : clone(demoInstallations),
    repositories,
    notificationChannels,
    notificationDeliveries,
    auditLogs: empty ? [] : clone(demoAuditLogs),
    apiTokens: makeApiTokens(),
    deviceLogins: makeDeviceLogins(),
    approvalRequests: empty ? [] : clone(demoApprovalRequests),
    mcpOAuthRequests: makeMcpOAuthRequests(),
    artifactStorage: clone(demoArtifactStorageSettings),
    preferences: clone(demoInstancePreferences),
    aiSettings: clone(demoAiSettings),
    buildExplanations: empty ? {} : clone(demoBuildExplanations),
    externalAccessNetwork: {
      allowed_origins: [],
      source: 'default',
      updated_at: ago(86400 * 30),
    },
    trustedProxy: {
      user_email_header: 'x-oore-user-email',
      trusted_proxy_cidrs: [],
      has_shared_secret: false,
      has_warpgate_ticket: false,
      updated_at: ago(86400 * 30),
    },
    oidc:
      scenario === 'setup'
        ? {
            configured: false,
            issuer: '',
            clientId: '',
            hasClientSecret: false,
            configuredAt: 0,
          }
        : {
            configured: true,
            issuer: 'https://accounts.google.com',
            clientId: '418220617342-oore.apps.googleusercontent.com',
            hasClientSecret: false,
            configuredAt: ago(86400 * 30),
          },
    retentionPolicy: clone(demoRetentionPolicy),
    lastCleanup: clone(demoLastCleanup),
    projectRetentionOverrides: {},
    setupStatus:
      scenario === 'setup'
        ? {
            instance_id: DEMO_INSTANCE_ID,
            state: 'bootstrap_pending',
            runtime_mode: 'local',
            remote_auth_mode: 'oidc',
            setup_mode: true,
            is_configured: false,
          }
        : {
            instance_id: DEMO_INSTANCE_ID,
            state: 'ready',
            runtime_mode: empty ? 'local' : 'remote',
            remote_auth_mode: 'oidc',
            setup_mode: false,
            is_configured: true,
          },
    setupOwnerEmail: scenario === 'setup' ? null : DEMO_USER_EMAIL,
    androidSigning: empty ? {} : clone(demoAndroidSigning),
    iosSigning: {},
    iosDevices: {},
    signingIdentities: empty ? [] : clone(demoSigningIdentities),
    workflowSettings: empty ? {} : clone(demoWorkflowSettings),
    testerGroups,
    buildShares,
    latestInstallLinks: new Map(),
    keptBuilds: new Set(),
    deviceRegistrations: new Map(),
    notificationPreferences: new Map(),
    appStoreConfigs,
    playConnections,
    appStoreConnections,
    secrets,
    playConfigs,
    playChecks,
    releaseFreezes: new Map(),
    appStoreConnectKeys: [
      {
        id: DEMO_SHARED_KEY_ID,
        name: 'Example team key',
        key_id: 'T8K2L4M6NP',
        issuer_id: '69d2de96-0000-47e3-e053-0824d011072a',
        created_at: ago(40 * DAY),
        updated_at: ago(40 * DAY),
      },
    ],
  }

  if (scenario === 'blocked') {
    state.preferences.direct_macos_runner_paused = true
    const blocked = state.builds.find(
      (build) => build.id === EXTRA_BUILD_IDS.policyBlocked,
    )
    if (blocked) blocked.runner_policy_block_reason = 'instance_paused'
  }

  if (scenario === 'degraded') {
    const github = state.integrations.find(
      (integration) => integration.id === INTEGRATION_IDS.github,
    )
    if (github) github.status = 'error'
    const gitlab = state.integrations.find(
      (integration) => integration.id === INTEGRATION_IDS.gitlab,
    )
    if (gitlab) {
      gitlab.status = 'error'
      gitlab.status_reason = 'rejected'
      gitlab.status_checked_at = Math.floor(Date.now() / 1000) - 600
    }
    for (const runner of state.runners) {
      runner.status =
        runner.id === RUNNER_IDS.macStudio ? 'draining' : 'offline'
    }
    const blocked = state.builds.find(
      (build) => build.id === EXTRA_BUILD_IDS.policyBlocked,
    )
    if (blocked) blocked.runner_policy_block_reason = 'repository_unavailable'
  }

  if (scenario === 'empty' || scenario === 'setup') {
    state.preferences.runtime_mode = 'local'
  }

  return state
}

export const demoState = createDemoState()

export function resetDemoState(
  scenario: DemoScenario = 'operating',
): DemoState {
  Object.assign(demoState, createDemoState(scenario))
  return demoState
}

export function readDemoScenario(search: string): DemoScenario {
  const candidate = new URLSearchParams(search).get('demoScenario')
  return candidate === 'blocked' ||
    candidate === 'degraded' ||
    candidate === 'empty' ||
    candidate === 'setup'
    ? candidate
    : 'operating'
}

export function demoSessionExpiresAt(): number {
  return DEMO_AUTH_EXPIRES_AT
}
