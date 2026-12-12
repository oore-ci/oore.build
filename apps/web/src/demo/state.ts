import type {
  ApiTokenSummary,
  AppStoreConnectionTestResponse,
  AppStorePublishConfig,
  Build,
  BuildExplanation,
  DeviceLoginRequestSummary,
  DeviceRegistration,
  ExternalAccessNetworkSettings,
  GooglePlayCredentialsTestResponse,
  GooglePlayPublishConfig,
  IntegrationRepository,
  McpOAuthRequestSummary,
  NotificationChannel,
  NotificationDelivery,
  NotificationPreferences,
  Pipeline,
  PipelineWorkflowSettings,
  Project,
  ProjectRole,
  ReleaseFreeze,
  RepositoryWorkflowPreview,
  Runner,
  SecretSummary,
  SetupStatus,
  TesterGroup,
  TokenAbility,
  TrustedProxySettingsPublic,
  User,
  UserRole,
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
import { demoEnvironments, demoPromotions } from './data/environments'
import { demoPipelines } from './data/pipelines'
import {
  demoAndroidSigning,
  demoSigningIdentities,
  demoWorkflowSettings,
} from './data/signing-identities'
import { demoReleaseHistory, demoReleases } from './data/releases'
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
export type DemoDeviceLogin = Omit<
  DeviceLoginRequestSummary,
  'role' | 'available_abilities'
>
export type DemoMcpOAuthRequest = Omit<
  McpOAuthRequestSummary,
  'role' | 'available_abilities'
> & { request: string; state: string }
export type DemoState = ReturnType<typeof createDemoState>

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

const D = 86_400
const H = 3_600
const GIB = 1024 ** 3
const P = PROJECT_IDS
const U = USER_IDS
const clone = <T>(value: T): T => structuredClone(value)
const rows = (t: string) =>
  t
    .trim()
    .split('\n')
    .map((l) => l.split('|'))

const ABILITIES = new Map<string, TokenAbility>([
  ['read', 'read'],
  ['build', 'build'],
  ['release_operate', 'release_operate'],
  ['release_manage', 'release_manage'],
  ['manage', 'manage'],
])
const ROLES = new Map<string, UserRole>([
  ['owner', 'owner'],
  ['admin', 'admin'],
  ['developer', 'developer'],
  ['qa_viewer', 'qa_viewer'],
])
const parseAbilities = (csv: string): Array<TokenAbility> =>
  csv.split(',').flatMap((k) => {
    const a = ABILITIES.get(k)
    return a ? [a] : []
  })

const ALL_MAINTAINER = {
  [P.flutterShop]: 'maintainer',
  [P.internalAdmin]: 'maintainer',
  [P.nativePayments]: 'maintainer',
} satisfies Partial<Record<string, ProjectRole>>

const BASE_PERSONAS: Array<DemoPersona> = [
  {
    userId: U.owner,
    email: 'demo+owner@oore.build',
    displayName: 'Alex Chen',
    role: 'owner',
    token: 'demo-session-token-owner',
    projectRoles: ALL_MAINTAINER,
  },
  {
    userId: U.admin,
    email: 'demo+admin@oore.build',
    displayName: 'Jamie Park',
    role: 'admin',
    token: 'demo-session-token-admin',
    projectRoles: ALL_MAINTAINER,
  },
  {
    userId: U.developer,
    email: 'demo+developer@oore.build',
    displayName: 'Morgan Lee',
    role: 'developer',
    token: 'demo-session-token-developer',
    projectRoles: {
      [P.flutterShop]: 'maintainer',
      [EXTRA_PROJECT_IDS.developerTools]: 'developer',
      [P.nativePayments]: 'developer',
    },
  },
  {
    userId: U.qaViewer,
    email: 'demo+qa@oore.build',
    displayName: 'Taylor Ruiz',
    role: 'qa_viewer',
    token: 'demo-session-token-qa',
    projectRoles: { [P.flutterShop]: 'viewer', [P.nativePayments]: 'viewer' },
  },
]
export const DEMO_PERSONAS = BASE_PERSONAS

const GENERATED_APPS = rows(`
Rider|Customer app for booking and tracking rides
Driver|Driver app with trips, earnings and navigation
Kitchen Display|Order screen for restaurant kitchens
Merchant|Store owners manage menus, orders and payouts
Loyalty|Points, rewards and member offers
Warehouse Scanner|Barcode scanning for picking and stock counts
Field Sales|Visits, quotes and orders for the sales team
Support Chat|In-app chat with the support desk
Fleet Tracker|Live vehicle positions for dispatchers
Point of Sale|Tablet checkout for stores
Courier|Pickup and delivery runs for couriers
Inventory|Stock levels and transfers across stores
Onboarding|Sign-up and identity checks for new partners
Kiosk|Self-service ordering on a fixed tablet
Wallet|Balance, top-ups and payment methods
Partner Portal|Reports and settings for partner businesses
Bookings|Appointments and table reservations
Returns|Refunds and returned items
Staff Rota|Shifts, swaps and time off`)

const FIRST_GENERATED = 6
function generatedRepoName(n: number): string {
  if (n === 4) return 'acme-corp/developer-tools'
  if (n === 5) return 'acme-corp/workflow-discovery'
  const app = GENERATED_APPS[n - FIRST_GENERATED]
  return app
    ? `acme-corp/${app[0].toLowerCase().replaceAll(' ', '-')}`
    : `acme-corp/service-${String(n).padStart(3, '0')}`
}

const makeGeneratedRepositories = (): Array<IntegrationRepository> =>
  Array.from({ length: 52 }, (_, i) => {
    const n = i + 4
    return {
      id: `repo-${String(n).padStart(3, '0')}`,
      installation_id: 'install-001',
      external_id: String(1_000 + n),
      full_name: generatedRepoName(n),
      default_branch: n % 3 === 0 ? 'develop' : 'main',
      is_private: n % 4 !== 0,
      allow_direct_macos_runner: n % 5 !== 0,
      created_at: ago(D * (40 - (n % 20))),
      updated_at: ago(H * n),
    }
  })

const wf = (
  path: string,
  platforms: Array<'android' | 'ios'>,
  workflows: Array<string> = [],
  execution: Partial<NonNullable<RepositoryWorkflowPreview['execution']>> = {},
): RepositoryWorkflowPreview => ({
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
    ...execution,
  },
})

const makePipeline = (
  id: string,
  project_id: string,
  name: string,
  config_path: string,
  platform: 'android' | 'ios',
  createdAgo: number,
  updatedAgo: number,
): Pipeline => ({
  id,
  project_id,
  name,
  config_path,
  config_path_explicit: true,
  execution_config: {
    platforms: [platform],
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
  created_at: ago(createdAgo),
  updated_at: ago(updatedAgo),
})

const makePaginatedPipelines = (): Array<Pipeline> =>
  (
    [
      ['Android smoke', 8, 'android'],
      ['iOS regression', 8, 'ios'],
      ['Release candidate', 9, 'android'],
    ] as const
  ).flatMap(([name, count, platform], gi) =>
    Array.from({ length: count }, (_, i) => {
      const num = String(i + 1).padStart(2, '0')
      const seq = gi * 10 + i
      return makePipeline(
        `pipe-demo-paginated-${gi + 1}-${num}`,
        PAGINATED_PIPELINE_PROJECT_ID,
        `${name} ${num}`,
        `.oore/${name.toLowerCase().replaceAll(' ', '-')}-${num}.yaml`,
        platform,
        D * (30 - seq),
        H * (30 - seq),
      )
    }),
  )

const EXTRA_STATUSES = new Map<string, Build['status']>([
  ['scheduled', 'scheduled'],
  ['assigned', 'assigned'],
  ['expired', 'expired'],
  ['queued', 'queued'],
])
const EXTRA_TRIGGERS = new Map<string, Build['trigger_type']>([
  ['schedule', 'schedule'],
  ['api', 'api'],
])
const makeExtraBuilds = (): Array<Build> =>
  // id|proj|pipe|num|status|trigger|branch|queued|updated|finished|runner|policy
  rows(`
${EXTRA_BUILD_IDS.scheduled}|${EXTRA_PROJECT_IDS.developerTools}|${EXTRA_PIPELINE_IDS.developerTools}|12|scheduled|schedule|main|900|900|||
${EXTRA_BUILD_IDS.assigned}|${EXTRA_PROJECT_IDS.developerTools}|${EXTRA_PIPELINE_IDS.developerTools}|11|assigned|api|main|1800|1200||runner-demo-busy-003|
${EXTRA_BUILD_IDS.expired}|${EXTRA_PROJECT_IDS.developerTools}|${EXTRA_PIPELINE_IDS.developerTools}|10|expired|schedule|main|${D * 2}|${D}|${D}||
${EXTRA_BUILD_IDS.policyBlocked}|${P.internalAdmin}|${PIPELINE_IDS.adminAndroid}|90|queued|api|develop|600|600|||repository_unavailable`).map(
    ([id, proj, pipe, num, st, trig, br, q, u, fin, runner, policy]) => {
      const b: Build = {
        id,
        project_id: proj,
        pipeline_id: pipe,
        build_number: Number(num),
        status: EXTRA_STATUSES.get(st) ?? 'queued',
        trigger_type: EXTRA_TRIGGERS.get(trig) ?? 'api',
        branch: br,
        config_snapshot: {},
        queued_at: ago(Number(q)),
        created_at: ago(Number(q)),
        updated_at: ago(Number(u)),
      }
      if (fin) b.finished_at = ago(Number(fin))
      if (runner) b.runner_id = runner
      if (policy === 'repository_unavailable') {
        b.runner_policy_block_reason = policy
      }
      return b
    },
  )

const makeApiTokens = (): Array<ApiTokenSummary> =>
  rows(`
token-demo-mcp-001|Example Chat (MCP)|oore_chat7e21|owner|${U.owner}|demo+owner@oore.build|${D * 2}|${-D * 88}|1500|read,build|1||||
token-demo-svc-001|GitHub Actions|oore_gha7c02f|developer|${U.deployBot}|deploy-bot|${D * 4 + H * 2}|${-D * 86}|1500|read,build|1|svc||${P.flutterShop}|demo+admin@oore.build
token-demo-001|Production deploys|oore_prod4a1c|developer|${U.owner}|demo+owner@oore.build|${D * 48}||480|read,build,release_operate,manage|0||||
token-demo-002|Release automation|oore_rel8b20e|admin|${U.admin}|demo+admin@oore.build|${D * 21}|${-D * 30}|${H * 3}|read,build,release_operate,release_manage|1||release_manage|${P.flutterShop}|
token-demo-003|Local CLI|oore_cli53f9d|developer|${U.developer}|demo+developer@oore.build|${D * 7}||${H * 18}|read,build|1||build||
token-demo-004|Old build agent|oore_old0c77a|developer|${U.developer}|demo+developer@oore.build|${D * 120}|${D * 30}|${D * 31}|read,build,release_operate,manage|0|exp|||
token-demo-005|Retired integration|oore_ret19e4b|qa_viewer|${U.owner}|demo+owner@oore.build|${D * 180}||${D * 90}|read|0|rev|||`).map(
    ([
      id,
      name,
      prefix,
      role,
      created_by,
      created_by_email,
      c,
      exp,
      used,
      ab,
      chosen,
      flags,
      appr,
      projs,
      issuedBy,
    ]) => {
      const token: ApiTokenSummary = {
        id,
        name,
        prefix,
        role: ROLES.get(role) ?? 'developer',
        created_by,
        created_by_email,
        created_at: ago(Number(c)),
        expires_at: exp ? ago(Number(exp)) : null,
        last_used_at: ago(Number(used)),
        is_expired: flags === 'exp',
        is_revoked: flags === 'rev',
        abilities: parseAbilities(ab),
        abilities_chosen: chosen === '1',
        project_ids: projs ? projs.split(',') : [],
      }
      if (flags === 'svc') token.service_account = true
      if (issuedBy) token.issued_by_email = issuedBy
      if (appr) token.approval_abilities = parseAbilities(appr)
      return token
    },
  )

const RUNNER_STATUSES = new Map<string, Runner['status']>([
  ['busy', 'busy'],
  ['draining', 'draining'],
])
const makeExtraRunners = (): Array<Runner> =>
  rows(`
runner-demo-busy-003|mac-studio-busy|busy|8|${U.admin}|30|97,27,32,14,61|warning
runner-demo-draining-004|mac-mini-draining|draining|20|${U.owner}|25|12,6,16,188,44|`).map(
    ([id, name, st, seen, by, days, metrics, pressure]) => {
      const [cpu, mu, mt, df, cache] = metrics.split(',').map(Number)
      const s = Number(seen)
      const r: Runner = {
        id,
        name,
        status: RUNNER_STATUSES.get(st) ?? 'busy',
        capabilities: { os: 'macOS', arch: 'arm64', xcode: '15.4' },
        labels: ['arm64', 'macos', 'macos-14', 'xcode-15'],
        custom_labels: [],
        metrics: {
          cpu_percent: cpu,
          memory_used_bytes: mu * GIB,
          memory_total_bytes: mt * GIB,
          disk_free_bytes: df * GIB,
          disk_total_bytes: 494 * GIB,
          cache_bytes: cache * GIB,
          collected_at: ago(s),
        },
        last_heartbeat_at: ago(s),
        registered_by: by,
        created_at: ago(D * Number(days)),
        updated_at: ago(s),
      }
      if (pressure === 'warning') r.disk_pressure = 'warning'
      return r
    },
  )

const makeDeviceLogins = (): Array<DemoDeviceLogin> =>
  rows(`
ABCD-EFGH|oore CLI on build-box|203.0.113.24|oore/0.1.60 (linux; x86_64)|40
BCDF-GHJK|oore CLI on ci-runner-3|198.51.100.7|oore/0.1.60 (linux; aarch64)|95`).map(
    ([user_code, client_name, requester_ip, requester_user_agent, at]) => ({
      user_code,
      client_name,
      requester_ip,
      requester_user_agent,
      created_at: ago(Number(at)),
      expires_at: ago(Number(at) - 600),
      status: 'pending',
    }),
  )

const makeMcpOAuthRequests = (): Array<DemoMcpOAuthRequest> =>
  rows(`
demo-chat|https://chat.example.com/oauth/client-metadata.json|chat.example.com|Example Chat|https://chat.example.com/|https://chat.example.com/api/mcp/auth_callback|chat.example.com|0|read,build|203.0.113.80|30
demo-local|https://tools.example.dev/mcp/client.json|tools.example.dev|Example Desktop Agent||http://127.0.0.1:33418/callback|127.0.0.1:33418|1|read,build,release_operate|198.51.100.12|70`).map(
    ([
      request,
      client_id,
      client_host,
      client_name,
      client_uri,
      redirect_uri,
      redirect_host,
      local,
      ab,
      requester_ip,
      at,
    ]) => ({
      request,
      client_id,
      client_host,
      client_name,
      client_uri: client_uri || null,
      logo_uri: null,
      redirect_uri,
      redirect_host,
      redirect_is_local: local === '1',
      requested_abilities: parseAbilities(ab),
      requester_ip,
      created_at: ago(Number(at)),
      expires_at: ago(Number(at) - 600),
      status: 'pending',
      state: 'demo-state',
    }),
  )

const makeProjectRoles = (personas: Array<DemoPersona>) => {
  const roles: Partial<Record<string, Record<string, ProjectRole>>> = {}
  for (const persona of personas) {
    for (const [pid, role] of Object.entries(persona.projectRoles)) {
      if (role) (roles[pid] ??= {})[persona.userId] = role
    }
  }
  return roles
}

export function createDemoState(scenario: DemoScenario = 'operating') {
  const empty = scenario === 'empty' || scenario === 'setup'
  const isSetup = scenario === 'setup'
  const personas = clone(BASE_PERSONAS)
  const users: Array<User> = [
    ...clone(demoUsers),
    {
      id: 'usr-demo-disabled-006',
      email: 'demo+disabled@oore.build',
      display_name: 'Riley Disabled',
      role: 'developer',
      status: 'disabled',
      created_at: ago(D * 45),
      updated_at: ago(D * 4),
    },
  ]
  const members = (ids: Array<string>) =>
    ids.flatMap((id) => {
      const u = users.find((c) => c.id === id)
      return u ? [{ user_id: u.id, email: u.email, name: u.display_name }] : []
    })

  const projects: Array<DemoProject> = empty
    ? []
    : [
        ...clone(demoProjects).map((p) => ({
          ...p,
          repository_id: p.repository_id?.split(':').at(-1),
        })),
        {
          id: EXTRA_PROJECT_IDS.developerTools,
          name: 'DeveloperTools',
          description:
            'Developer-owned tooling with project-level developer access',
          repository_id: 'repo-004',
          repository_full_name: generatedRepoName(4),
          repository_avatar_url: GITHUB_DEMO_AVATAR_URL,
          default_branch: 'main',
          settings: {},
          auto_add_pipelines: false,
          created_by: U.developer,
          created_at: ago(D * 12),
          updated_at: ago(H * 6),
        },
        {
          id: EXTRA_PROJECT_IDS.workflowOnly,
          name: 'WorkflowDiscovery',
          description:
            'Linked repository waiting for its first imported workflow',
          repository_id: 'repo-005',
          repository_full_name: generatedRepoName(5),
          repository_avatar_url: GITLAB_DEMO_AVATAR_URL,
          default_branch: 'main',
          settings: {},
          auto_add_pipelines: true,
          created_by: U.owner,
          created_at: ago(D * 8),
          updated_at: ago(H * 2),
        },
        ...GENERATED_APPS.map(([name, description], i) => {
          const n = i + FIRST_GENERATED
          const s = String(n).padStart(3, '0')
          const hasSrc = n !== 24
          return {
            id: `proj-demo-generated-${s}`,
            name,
            description,
            repository_id: hasSrc ? `repo-${s}` : undefined,
            repository_full_name: hasSrc ? generatedRepoName(n) : undefined,
            repository_avatar_url:
              n % 2 === 0 ? GITHUB_DEMO_AVATAR_URL : GITLAB_DEMO_AVATAR_URL,
            default_branch: n % 3 === 0 ? 'develop' : 'main',
            settings: {},
            auto_add_pipelines: false,
            created_by: U.owner,
            created_at: ago(D * n),
            updated_at: ago(H * n),
          }
        }),
      ]

  const repositories: Partial<Record<string, Array<IntegrationRepository>>> =
    empty ? {} : clone(demoRepositories)
  if (!empty) {
    repositories[INTEGRATION_IDS.github] = [
      ...(repositories[INTEGRATION_IDS.github] ?? []),
      ...makeGeneratedRepositories(),
    ]
  }

  const runners: Array<Runner> = isSetup
    ? []
    : scenario === 'empty'
      ? demoRunners.slice(1, 2).map((r) => ({
          ...clone(r),
          name: 'this-mac',
          status: 'online' as const,
          last_heartbeat_at: ago(10),
        }))
      : [...clone(demoRunners), ...makeExtraRunners()]

  const notificationChannels: Array<NotificationChannel> = empty
    ? []
    : [
        ...clone(demoNotificationChannels),
        {
          id: 'notif-demo-disabled-004',
          name: 'Paused release webhook',
          channel_type: 'webhook',
          enabled: false,
          events: ['succeeded'],
          has_url: true,
          has_secret: false,
          has_smtp_config: false,
          slack_mentions: [],
          created_by: U.admin,
          created_at: ago(D * 20),
          updated_at: ago(D * 5),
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

  const PLAY_EMAIL = 'oore-publisher@oore-demo.iam.gserviceaccount.com'
  const NOT_INVITED = 'build.oore.demo.payments'
  const shopPlayCheck: GooglePlayCredentialsTestResponse = {
    ok: true,
    service_account_secret: 'PLAY_SERVICE_ACCOUNT',
    message: `${PLAY_EMAIL} can publish build.oore.demo.shop on Google Play.`,
    package_name: 'build.oore.demo.shop',
    service_account_email: PLAY_EMAIL,
    checked_at: ago(2 * H),
  }

  const testerGroups = new Map<string, TesterGroup>()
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
    for (const [id, name, ids, c, u] of [
      ['tg-demo-qa', 'QA team', [U.qaViewer, U.developer, U.admin], 20, 3],
      ['tg-demo-design', 'Design review', [U.owner, U.qaViewer], 12, 12],
    ] as const) {
      testerGroups.set(id, {
        id,
        name,
        members: members([...ids]),
        created_at: ago(D * c),
        updated_at: ago(D * u),
      })
    }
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
      updated_at: ago(D * 2),
    })
    playConnections.set(P.flutterShop, {
      service_account_secret: 'PLAY_SERVICE_ACCOUNT',
      package_name: 'build.oore.demo.shop',
      last_check: shopPlayCheck,
      updated_at: ago(5 * D),
    })
    playConnections.set(P.nativePayments, {
      service_account_secret: 'PLAY_SERVICE_ACCOUNT',
      package_name: NOT_INVITED,
      last_check: {
        ok: false,
        service_account_secret: 'PLAY_SERVICE_ACCOUNT',
        message: `${PLAY_EMAIL} is not invited for ${NOT_INVITED} in Play Console.`,
        package_name: NOT_INVITED,
        service_account_email: PLAY_EMAIL,
        checked_at: ago(26 * H),
      },
      updated_at: ago(2 * D),
    })
    appStoreConnections.set(P.flutterShop, {
      key_id: DEMO_SHARED_KEY_ID,
      bundle_id: 'build.oore.demo.shop',
      last_check: {
        ok: true,
        message:
          'Key T8K2L4M6NP can reach build.oore.demo.shop in App Store Connect.',
        bundle_id: 'build.oore.demo.shop',
        checked_at: ago(3 * H),
      },
      updated_at: ago(5 * D),
    })
    playConfigs.set(PIPELINE_IDS.shopAndroid, {
      config: {
        enabled: true,
        service_account_secret: '',
        track: 'production',
        rollout_percent: 5,
        draft: false,
        release_notes: 'changelog',
        release_notes_locale: 'en-US',
        upload_mapping: true,
      },
      updated_at: ago(5 * D),
    })
    playChecks.set(PIPELINE_IDS.shopAndroid, { ...shopPlayCheck })
  }

  const secret = (
    name: string,
    scope: SecretSummary['scope'],
    c: number,
    u: number,
    project_id?: string,
    pipeline_id?: string,
  ): SecretSummary => {
    const s: SecretSummary = {
      name,
      scope,
      created_at: ago(c),
      updated_at: ago(u),
    }
    if (project_id) s.project_id = project_id
    if (pipeline_id) s.pipeline_id = pipeline_id
    return s
  }
  const secrets: Array<SecretSummary> = [
    secret('SENTRY_AUTH_TOKEN', 'instance', 30 * D, 12 * D),
    secret('PLAY_SERVICE_ACCOUNT', 'instance', 40 * D, 40 * D),
    ...(empty
      ? []
      : [
          secret(
            'PLAY_SERVICE_ACCOUNT',
            'project',
            9 * D,
            9 * D,
            P.flutterShop,
          ),
          secret(
            'SENTRY_AUTH_TOKEN',
            'pipeline',
            2 * D,
            H,
            P.flutterShop,
            PIPELINE_IDS.shopAndroid,
          ),
        ]),
  ]

  const record = <V>(init: Partial<Record<string, V>> = {}) => init
  const externalAccessNetwork: ExternalAccessNetworkSettings = {
    allowed_origins: [],
    source: 'default',
    updated_at: ago(D * 30),
  }
  const trustedProxy: TrustedProxySettingsPublic = {
    user_email_header: 'x-oore-user-email',
    trusted_proxy_cidrs: [],
    has_shared_secret: false,
    has_warpgate_ticket: false,
    updated_at: ago(D * 30),
  }
  const setupStatus: SetupStatus = {
    instance_id: DEMO_INSTANCE_ID,
    state: isSetup ? 'bootstrap_pending' : 'ready',
    runtime_mode: empty ? 'local' : 'remote',
    remote_auth_mode: 'oidc',
    setup_mode: isSetup,
    is_configured: !isSetup,
  }

  const pipelines: Array<Pipeline> = empty
    ? []
    : [
        ...clone(demoPipelines),
        makePipeline(
          EXTRA_PIPELINE_IDS.developerTools,
          EXTRA_PROJECT_IDS.developerTools,
          'Tooling Checks',
          '.oore/tooling.yaml',
          'android',
          D * 10,
          H * 4,
        ),
        ...makePaginatedPipelines(),
      ]
  const builds: Array<Build> = empty
    ? []
    : [...clone(demoBuilds), ...makeExtraBuilds()]
  const notificationDeliveries: Array<NotificationDelivery> = empty
    ? []
    : [
        ...clone(demoNotificationDeliveries),
        {
          id: 'delivery-demo-pending-006',
          channel_id: notificationChannels[0].id,
          build_id: EXTRA_BUILD_IDS.scheduled,
          event_type: 'timed_out',
          status: 'pending',
          attempt_count: 0,
          created_at: ago(120),
        },
      ]

  const state = {
    scenario,
    personas,
    users,
    projects,
    favoriteProjects: record<Array<string>>(
      empty ? {} : { [U.owner]: [P.flutterShop] },
    ),
    projectRoles: empty
      ? record<Record<string, ProjectRole>>()
      : makeProjectRoles(personas),
    pipelines,
    repositoryWorkflows: record<Array<RepositoryWorkflowPreview>>(
      empty
        ? {}
        : {
            [EXTRA_PROJECT_IDS.workflowOnly]: [
              wf('.oore/release.yaml', ['android', 'ios'], [], {
                artifact_patterns: [
                  'build/app/outputs/**/*.apk',
                  'build/ios/**/*.ipa',
                ],
              }),
              {
                path: '.oore/invalid.yaml',
                valid: false,
                errors: [
                  'execution.platforms must contain at least one platform',
                ],
                workflows: [],
              },
            ],
            [P.flutterShop]: [
              wf(
                '.oore.release.yaml',
                ['android', 'ios'],
                ['beta', 'production'],
                {
                  isolation: 'vm',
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
              ),
              wf('.oore/android-release.yaml', ['android']),
              wf('.oore.nightly.yaml', ['android', 'ios']),
              wf('.oore/qa/smoke.yml', ['android'], ['smoke', 'full']),
            ],
            [P.internalAdmin]: [
              wf('ci/oore.yaml', ['android'], ['debug', 'staging'], {
                flutter_version: null,
                platform_commands: { android: 'flutter build apk --debug' },
              }),
            ],
            [P.nativePayments]: [
              wf(
                '.oore/release.yaml',
                ['android', 'ios'],
                ['adhoc', 'release', 'nightly'],
                {
                  commands: {
                    pre_build: ['flutter pub get', 'flutter analyze'],
                    build: [],
                    post_build: ['flutter test'],
                  },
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
              ),
            ],
          },
    ),
    repositoryWorkflowBranches: record<
      Record<string, Array<RepositoryWorkflowPreview>>
    >(
      empty
        ? {}
        : {
            [P.flutterShop]: {
              develop: [
                wf(
                  '.oore/ios-release.yaml',
                  ['ios'],
                  ['testflight', 'app-store'],
                  {
                    isolation: 'vm',
                    platform_commands: { ios: 'flutter build ipa --release' },
                    artifact_patterns: ['build/ios/ipa/*.ipa'],
                  },
                ),
              ],
            },
          },
    ),
    builds,
    buildEvents: record<(typeof demoBuildEvents)[keyof typeof demoBuildEvents]>(
      empty ? {} : clone(demoBuildEvents),
    ),
    releaseNotes: empty ? [] : clone(demoReleaseNotes),
    releases: empty ? [] : clone(demoReleases),
    releaseHistory: record<
      NonNullable<(typeof demoReleaseHistory)[keyof typeof demoReleaseHistory]>
    >(empty ? {} : clone(demoReleaseHistory)),
    environments: empty ? [] : clone(demoEnvironments),
    promotions: empty ? [] : clone(demoPromotions),
    buildLogs: record<(typeof demoBuildLogs)[keyof typeof demoBuildLogs]>(
      empty ? {} : clone(demoBuildLogs),
    ),
    buildTests: record<(typeof demoBuildTests)[keyof typeof demoBuildTests]>(
      empty ? {} : clone(demoBuildTests),
    ),
    buildFeedback: record<
      (typeof demoBuildFeedback)[keyof typeof demoBuildFeedback]
    >(empty ? {} : clone(demoBuildFeedback)),
    artifacts: record<(typeof demoArtifacts)[string]>(artifacts),
    runners,
    integrations: empty ? [] : clone(demoIntegrations),
    installations: record<
      (typeof demoInstallations)[keyof typeof demoInstallations]
    >(empty ? {} : clone(demoInstallations)),
    repositories:
      record<(typeof demoRepositories)[keyof typeof demoRepositories]>(
        repositories,
      ),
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
    buildExplanations: record<BuildExplanation>(
      empty ? {} : clone(demoBuildExplanations),
    ),
    externalAccessNetwork,
    trustedProxy,
    oidc: isSetup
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
          configuredAt: ago(D * 30),
        },
    retentionPolicy: clone(demoRetentionPolicy),
    lastCleanup: clone(demoLastCleanup) || null,
    setupStatus,
    setupOwnerEmail: isSetup ? null : DEMO_USER_EMAIL,
    androidSigning: record<JsonObject>(empty ? {} : clone(demoAndroidSigning)),
    iosSigning: record<JsonObject>(),
    signingIdentities: empty ? [] : clone(demoSigningIdentities),
    workflowSettings: record<Array<PipelineWorkflowSettings>>(
      empty ? {} : clone(demoWorkflowSettings),
    ),
    testerGroups,
    deviceRegistrations: new Map<string, DemoDeviceRegistrationEntry>(),
    notificationPreferences: new Map<string, NotificationPreferences>(),
    appStoreConfigs,
    playConnections,
    appStoreConnections,
    secrets,
    playConfigs,
    playChecks,
    releaseFreezes: new Map<string, ReleaseFreeze>(),
    appStoreConnectKeys: [
      {
        id: DEMO_SHARED_KEY_ID,
        name: 'Example team key',
        key_id: 'T8K2L4M6NP',
        issuer_id: '69d2de96-0000-47e3-e053-0824d011072a',
        created_at: ago(40 * D),
        updated_at: ago(40 * D),
      },
    ] satisfies Array<DemoAppStoreConnectKey>,
  }

  const blocked = state.builds.find(
    (b) => b.id === EXTRA_BUILD_IDS.policyBlocked,
  )
  if (scenario === 'blocked') {
    state.preferences.direct_macos_runner_paused = true
    if (blocked) blocked.runner_policy_block_reason = 'instance_paused'
  } else if (scenario === 'degraded') {
    for (const i of state.integrations) {
      if (i.id === INTEGRATION_IDS.github) i.status = 'error'
      if (i.id === INTEGRATION_IDS.gitlab) {
        i.status = 'error'
        i.status_reason = 'rejected'
        i.status_checked_at = Math.floor(Date.now() / 1000) - 600
      }
    }
    for (const r of state.runners) {
      r.status = r.id === RUNNER_IDS.macStudio ? 'draining' : 'offline'
    }
    if (blocked) blocked.runner_policy_block_reason = 'repository_unavailable'
  }
  if (empty) state.preferences.runtime_mode = 'local'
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
  const c = new URLSearchParams(search).get('demoScenario')
  return c === 'blocked' || c === 'degraded' || c === 'empty' || c === 'setup'
    ? c
    : 'operating'
}

export const demoSessionExpiresAt = (): number => DEMO_AUTH_EXPIRES_AT
