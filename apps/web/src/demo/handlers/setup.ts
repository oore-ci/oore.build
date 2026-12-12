import { demoApi } from './api'
import { http } from 'msw'
import * as z from 'zod'
import { DEMO_INSTANCE_ID, DEMO_USER_EMAIL } from '../seed'
import { READ_ONLY_REASON } from '../demo-mode'
import { demoState } from '../state'
import { demoDelay, demoError, json, nowEpoch, parseBody } from './helpers'

const demoRelease = {
  phase: 'idle',
  managed_service: true,
  version: '0.1.0-alpha.24',
  latest_version: '0.1.0-alpha.24',
  channel: 'alpha',
  github_repo: 'oore-ci/oore.build',
  update_available: false,
  release_name: 'Oore 0.1.0 Alpha 24',
  release_notes: 'Role-aware demo data and mobile release workflows.',
  release_url: 'https://github.com/oore-ci/oore.build/releases',
  changelog_url: 'https://github.com/oore-ci/oore.build/releases',
}

const demoReleaseEntry = (alpha: number, daysAgo: number, notes: string) => {
  const version = `0.1.0-alpha.${alpha}`
  return {
    version,
    tag: `v${version}`,
    published_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    release_name: `v${version}`,
    release_notes: `# v${version}\n\nChanges since v0.1.0-alpha.${alpha - 1}:\n\n${notes}`,
    release_url: `https://github.com/oore-ci/oore.build/releases/tag/v${version}`,
  }
}

function demoReleaseStatus() {
  if (demoState.scenario !== 'degraded') return demoRelease
  const releases = [
    demoReleaseEntry(
      27,
      0,
      '- fix(release): pin the Bun launcher runtime hashes (#771)',
    ),
    demoReleaseEntry(
      26,
      1,
      '- feat(web): filter builds by pipeline (#767)\n- fix(secrets): allow deleting a Play secret when a wider one takes over (#775)',
    ),
    demoReleaseEntry(
      25,
      2,
      '- feat(daemon,web): test Google Play credentials from the Publishing tab (#770)\n- fix(web): keep build logs in a fixed panel (#777)',
    ),
  ]
  const top = releases[0]
  return {
    ...demoRelease,
    latest_version: top.version,
    update_available: true,
    release_name: top.release_name,
    release_notes: top.release_notes,
    release_url: top.release_url,
    changelog_url: `https://github.com/oore-ci/oore.build/compare/v${demoRelease.version}...${top.tag}`,
    releases,
  }
}

const SESSION_EXP = 4102444800
const readOnly = () => demoError(READ_ONLY_REASON, 'demo_read_only', 403)
const healthBase = {
  ok: true,
  package_version: demoRelease.version,
  version: demoRelease.version,
  channel: demoRelease.channel,
  github_repo: demoRelease.github_repo,
}

export const setupHandlers = [
  demoApi.healthz(() => json({ ...healthBase, status: 'ok' })),
  demoApi.readyz(() =>
    json({
      database: true,
      encryption: true,
      migrations: true,
      ok: true,
      package_version: demoRelease.version,
      version: demoRelease.version,
    }),
  ),
  http.get('/__oore_web_healthz', () => json(healthBase)),
  http.get('/__oore_web_update', () => json(demoReleaseStatus())),
  http.post('/__oore_web_update', readOnly),
  demoApi.getRuntimeUpdateStatus(() =>
    json(
      demoState.scenario === 'degraded'
        ? {
            phase: 'failed',
            managed_service: true,
            error: 'The last update health check failed.',
          }
        : { phase: 'idle', managed_service: true },
    ),
  ),
  demoApi.startRuntimeUpdate(readOnly),
  demoApi.getRuntimeUpdatePreflight(() =>
    json({
      ready: true,
      checked_at: nowEpoch(),
      checks: [
        {
          id: 'updater_loaded',
          label: 'Update supervisor loaded',
          status: 'pass',
          detail: 'system/build.oore.oore-updater',
        },
      ],
    }),
  ),
  demoApi.getSetupStatus(async () => {
    await demoDelay(100)
    return json(demoState.setupStatus)
  }),
  demoApi.verifyBootstrapToken(async () => {
    await demoDelay(200)
    return json({ session_token: 'demo-setup-token', expires_at: SESSION_EXP })
  }),
  demoApi.getSetupSummary(async () => {
    await demoDelay(150)
    return json({
      instance_id: DEMO_INSTANCE_ID,
      state: demoState.setupStatus.state,
      issuer_url: demoState.oidc.issuer || null,
      client_id: demoState.oidc.clientId || null,
      has_client_secret: demoState.oidc.hasClientSecret,
      owner_email: demoState.setupOwnerEmail,
    })
  }),
  demoApi.setupPreferences(async ({ request }) => {
    await demoDelay(200)
    const body = await parseBody(
      request,
      z.object({
        runtime_mode: z.enum(['local', 'remote']).optional(),
        remote_auth_mode: z.enum(['oidc', 'trusted_proxy']).optional(),
      }),
    )
    demoState.setupStatus.runtime_mode = body.runtime_mode ?? 'local'
    demoState.setupStatus.remote_auth_mode = body.remote_auth_mode ?? 'oidc'
    return json({
      runtime_mode: demoState.setupStatus.runtime_mode,
      remote_auth_mode: demoState.setupStatus.remote_auth_mode,
      session_expires_at: SESSION_EXP,
    })
  }),
  demoApi.configureOidc(async ({ request }) => {
    await demoDelay(200)
    const body = await parseBody(
      request,
      z.object({
        issuer_url: z.string(),
        client_id: z.string(),
        client_secret: z.string().optional(),
        clear_client_secret: z.boolean().optional(),
      }),
    )
    demoState.setupStatus.state = 'idp_configured'
    demoState.oidc.configured = true
    demoState.oidc.issuer = body.issuer_url
    demoState.oidc.clientId = body.client_id
    if (body.client_secret) demoState.oidc.hasClientSecret = true
    else if (body.clear_client_secret) demoState.oidc.hasClientSecret = false
    return json({
      state: 'idp_configured',
      discovered_issuer: body.issuer_url,
      session_expires_at: SESSION_EXP,
    })
  }),
  demoApi.setupOidcStart(async () => {
    await demoDelay(200)
    return json({ authorization_url: '#demo-setup-oidc', state: 'demo-state' })
  }),
  demoApi.setupOidcVerify(async () => {
    await demoDelay(200)
    demoState.setupStatus.state = 'owner_created'
    demoState.setupOwnerEmail = 'alex@oore.build'
    return json({
      state: 'owner_created',
      owner_email: 'alex@oore.build',
      oidc_subject: 'demo-oidc-subject-001',
      session_expires_at: SESSION_EXP,
    })
  }),
  demoApi.setupOwnerClaimTrustedProxy(async () => {
    await demoDelay(200)
    demoState.setupStatus.state = 'owner_created'
    demoState.setupOwnerEmail = DEMO_USER_EMAIL
    return json({
      state: 'owner_created',
      owner_email: DEMO_USER_EMAIL,
      session_expires_at: SESSION_EXP,
    })
  }),
  demoApi.setupLocalOwnerCreate(async ({ request }) => {
    await demoDelay(200)
    const body = await parseBody(
      request,
      z.object({ email: z.string().optional() }),
    )
    demoState.setupStatus.state = 'owner_created'
    demoState.setupOwnerEmail = body.email ?? 'owner@local'
    return json({
      state: 'owner_created',
      owner_email: demoState.setupOwnerEmail,
      session_expires_at: SESSION_EXP,
    })
  }),
  demoApi.completeSetup(async () => {
    await demoDelay(200)
    Object.assign(demoState.setupStatus, {
      state: 'ready',
      setup_mode: false,
      is_configured: true,
    })
    return json({ state: 'ready', instance_id: DEMO_INSTANCE_ID })
  }),
]
