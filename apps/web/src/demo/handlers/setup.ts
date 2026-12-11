import { demoApi } from './api'
import { HttpResponse, http } from 'msw'
import * as z from 'zod'
import { DEMO_INSTANCE_ID, DEMO_USER_EMAIL } from '../seed'
import { READ_ONLY_REASON } from '../demo-mode'
import { demoState } from '../state'
import { demoDelay, demoError, nowEpoch } from './helpers'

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

function demoReleaseEntry(alpha: number, daysAgo: number, notes: string) {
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

// The degraded scenario is three releases behind, so the update dialog shows
// a changelog that spans more than the latest release.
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
  return {
    ...demoRelease,
    latest_version: releases[0].version,
    update_available: true,
    release_name: releases[0].release_name,
    release_notes: releases[0].release_notes,
    release_url: releases[0].release_url,
    changelog_url: `https://github.com/oore-ci/oore.build/compare/v${demoRelease.version}...${releases[0].tag}`,
    releases,
  }
}

export const setupHandlers = [
  demoApi.healthz(() =>
    HttpResponse.json({
      ok: true,
      status: 'ok',
      package_version: demoRelease.version,
      version: demoRelease.version,
      channel: demoRelease.channel,
      github_repo: demoRelease.github_repo,
    }),
  ),
  demoApi.readyz(() =>
    HttpResponse.json({
      database: true,
      encryption: true,
      migrations: true,
      ok: true,
      package_version: demoRelease.version,
      version: demoRelease.version,
    }),
  ),
  http.get('/__oore_web_healthz', () =>
    HttpResponse.json({
      ok: true,
      package_version: demoRelease.version,
      version: demoRelease.version,
      channel: demoRelease.channel,
      github_repo: demoRelease.github_repo,
    }),
  ),
  http.get('/__oore_web_update', () => HttpResponse.json(demoReleaseStatus())),
  http.post('/__oore_web_update', () =>
    demoError(READ_ONLY_REASON, 'demo_read_only', 403),
  ),
  demoApi.getRuntimeUpdateStatus(() =>
    HttpResponse.json(
      demoState.scenario === 'degraded'
        ? {
            phase: 'failed',
            managed_service: true,
            error: 'The last update health check failed.',
          }
        : { phase: 'idle', managed_service: true },
    ),
  ),
  demoApi.startRuntimeUpdate(() =>
    demoError(READ_ONLY_REASON, 'demo_read_only', 403),
  ),
  demoApi.getRuntimeUpdatePreflight(() =>
    HttpResponse.json({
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
    return HttpResponse.json(demoState.setupStatus)
  }),

  // Setup flow endpoints — return plausible responses in case someone navigates there
  demoApi.verifyBootstrapToken(async () => {
    await demoDelay(200)
    return HttpResponse.json({
      session_token: 'demo-setup-token',
      expires_at: 4102444800,
    })
  }),

  demoApi.getSetupSummary(async () => {
    await demoDelay(150)
    return HttpResponse.json({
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
    const body = z
      .object({
        runtime_mode: z.enum(['local', 'remote']).optional(),
        remote_auth_mode: z.enum(['oidc', 'trusted_proxy']).optional(),
      })
      .parse(await request.json())
    demoState.setupStatus.runtime_mode = body.runtime_mode ?? 'local'
    demoState.setupStatus.remote_auth_mode = body.remote_auth_mode ?? 'oidc'
    return HttpResponse.json({
      runtime_mode: demoState.setupStatus.runtime_mode,
      remote_auth_mode: demoState.setupStatus.remote_auth_mode,
      session_expires_at: 4102444800,
    })
  }),

  demoApi.configureOidc(async ({ request }) => {
    await demoDelay(200)
    const body = z
      .object({
        issuer_url: z.string(),
        client_id: z.string(),
        client_secret: z.string().optional(),
        clear_client_secret: z.boolean().optional(),
      })
      .parse(await request.json())
    demoState.setupStatus.state = 'idp_configured'
    demoState.oidc.configured = true
    demoState.oidc.issuer = body.issuer_url
    demoState.oidc.clientId = body.client_id
    if (body.client_secret) demoState.oidc.hasClientSecret = true
    else if (body.clear_client_secret) demoState.oidc.hasClientSecret = false
    return HttpResponse.json({
      state: 'idp_configured',
      discovered_issuer: body.issuer_url,
      session_expires_at: 4102444800,
    })
  }),

  demoApi.setupTrustedProxyConfigure(async ({ request }) => {
    await demoDelay(200)
    const body = z
      .object({
        setup_owner_email: z.string().optional(),
        shared_secret: z.string().optional(),
      })
      .parse(await request.json())
    demoState.setupStatus.state = 'idp_configured'
    demoState.trustedProxy.has_shared_secret = !!body.shared_secret
    return HttpResponse.json({
      state: 'idp_configured',
      setup_owner_email: body.setup_owner_email,
      has_shared_secret: !!body.shared_secret,
      configured_at: nowEpoch(),
      session_expires_at: 4102444800,
    })
  }),

  demoApi.setupOidcStart(async () => {
    await demoDelay(200)
    return HttpResponse.json({
      authorization_url: '#demo-setup-oidc',
      state: 'demo-state',
    })
  }),

  demoApi.setupOidcVerify(async () => {
    await demoDelay(200)
    demoState.setupStatus.state = 'owner_created'
    demoState.setupOwnerEmail = 'alex@oore.build'
    return HttpResponse.json({
      state: 'owner_created',
      owner_email: 'alex@oore.build',
      oidc_subject: 'demo-oidc-subject-001',
      session_expires_at: 4102444800,
    })
  }),

  demoApi.setupOwnerClaimTrustedProxy(async () => {
    await demoDelay(200)
    demoState.setupStatus.state = 'owner_created'
    demoState.setupOwnerEmail = DEMO_USER_EMAIL
    return HttpResponse.json({
      state: 'owner_created',
      owner_email: DEMO_USER_EMAIL,
      session_expires_at: 4102444800,
    })
  }),

  demoApi.setupLocalOwnerCreate(async ({ request }) => {
    await demoDelay(200)
    const body = z
      .object({ email: z.string().optional() })
      .parse(await request.json())
    demoState.setupStatus.state = 'owner_created'
    demoState.setupOwnerEmail = body.email ?? 'owner@local'
    return HttpResponse.json({
      state: 'owner_created',
      owner_email: demoState.setupOwnerEmail,
      session_expires_at: 4102444800,
    })
  }),

  demoApi.completeSetup(async () => {
    await demoDelay(200)
    demoState.setupStatus.state = 'ready'
    demoState.setupStatus.setup_mode = false
    demoState.setupStatus.is_configured = true
    return HttpResponse.json({
      state: 'ready',
      instance_id: DEMO_INSTANCE_ID,
    })
  }),
]
