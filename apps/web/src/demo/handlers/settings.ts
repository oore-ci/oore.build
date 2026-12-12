import { demoApi } from './api'
import * as z from 'zod'
import type {
  ConfigureExternalAccessOidcRequest,
  ExternalAccessPreflightCheck,
  UpdateArtifactStorageSettingsRequest,
  UpdateExternalAccessNetworkSettingsRequest,
  UpdateInstancePreferencesRequest,
  UpdateTrustedProxySettingsRequest,
} from '@oore/client/models'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  instanceOnly,
  json,
  nowEpoch,
  parseBody,
} from './helpers'

const artifactStorageSchema = z.toZod<UpdateArtifactStorageSettingsRequest>()(
  z.object({
    provider: z.enum(['disabled', 'local', 's3', 'r2']),
    local_base_dir: z.string().nullish(),
    s3_bucket: z.string().nullish(),
    s3_region: z.string().nullish(),
    s3_endpoint: z.string().nullish(),
    access_key_id: z.string().nullish(),
    secret_access_key: z.string().nullish(),
  }),
)
const preferencesSchema = z.toZod<UpdateInstancePreferencesRequest>()(
  z.object({
    key_storage_mode: z.enum(['keychain', 'file']),
    runtime_mode: z.enum(['local', 'remote']).nullish(),
    remote_auth_mode: z.enum(['oidc', 'trusted_proxy']).nullish(),
    direct_macos_runner_paused: z.boolean().nullish(),
    mcp_enabled: z.boolean().nullish(),
  }),
)
const networkSchema = z.toZod<UpdateExternalAccessNetworkSettingsRequest>()(
  z.object({
    public_url: z.string().nullish(),
    artifact_delivery_url: z.string().nullish(),
    allowed_origins: z.array(z.string()),
  }),
)
const trustedProxySchema = z.toZod<UpdateTrustedProxySettingsRequest>()(
  z.object({
    user_email_header: z.string().nullish(),
    trusted_proxy_cidrs: z.array(z.string()).optional(),
    shared_secret: z.string().nullish(),
    warpgate_ticket: z.string().nullish(),
  }),
)
const oidcSchema = z.toZod<ConfigureExternalAccessOidcRequest>()(
  z.object({
    issuer_url: z.string(),
    client_id: z.string(),
    client_secret: z.string().nullish(),
  }),
)

function ensureExternalAccessDefaults(origin: string) {
  if (demoState.externalAccessNetwork.allowed_origins.length === 0) {
    demoState.externalAccessNetwork = {
      public_url: origin,
      allowed_origins: [origin],
      source: 'database',
      updated_at: nowEpoch(),
    }
  }
}

function buildPreflight(origin: string) {
  ensureExternalAccessDefaults(origin)
  const net = demoState.externalAccessNetwork
  const tp = demoState.trustedProxy
  const checks: Array<ExternalAccessPreflightCheck> = [
    {
      id: 'setup_ready',
      label: 'Setup complete',
      ok: true,
      message: 'Instance is ready.',
    },
    {
      id: 'public_url_https',
      label: 'Public URL is HTTPS',
      ok: (net.public_url ?? '').startsWith('https://'),
      message: 'Public URL uses HTTPS.',
      failure_code: 'external_access_https_required',
    },
    {
      id: 'public_origin_allowed',
      label: 'Frontend origin is allowed',
      ok: net.allowed_origins.includes(origin),
      message: 'Frontend origin is present in allowed origins.',
      failure_code: 'external_access_origin_not_allowed',
    },
  ]
  if (demoState.preferences.remote_auth_mode === 'trusted_proxy') {
    checks.push({
      id: 'trusted_proxy_configured',
      label: 'Trusted proxy configured',
      ok: !!tp.user_email_header && tp.has_shared_secret,
      message: tp.has_shared_secret
        ? 'Trusted Proxy settings are configured.'
        : 'Configure Trusted Proxy to enable External Access.',
      failure_code: 'external_access_trusted_proxy_not_configured',
    })
  } else {
    checks.push(
      {
        id: 'redirect_policy_consistent',
        label: 'Redirect policy is consistent',
        ok: true,
        message: 'Redirect URI policy matches configured origins.',
      },
      {
        id: 'oidc_configured',
        label: 'OIDC configured',
        ok: demoState.oidc.configured,
        message: demoState.oidc.configured
          ? `OIDC is configured (${demoState.oidc.issuer}).`
          : 'Configure OIDC to enable External Access.',
        failure_code: 'external_access_oidc_not_configured',
      },
    )
  }
  return { ready: checks.every((c) => c.ok), checks }
}

export const settingsHandlers = [
  demoApi.getArtifactStorageSettings(async () => {
    await demoDelay(150)
    return json({ settings: demoState.artifactStorage })
  }),

  demoApi.updateArtifactStorageSettings(
    instanceOnly('instance_settings:write', 300, async ({ request }) => {
      const body = await parseBody(request, artifactStorageSchema)
      demoState.artifactStorage = {
        ...demoState.artifactStorage,
        provider: body.provider,
        local_base_dir: body.local_base_dir,
        s3_bucket: body.s3_bucket,
        s3_region: body.s3_region,
        s3_endpoint: body.s3_endpoint,
        has_access_key_id:
          demoState.artifactStorage.has_access_key_id ||
          !!body.access_key_id?.trim(),
        has_secret_access_key:
          demoState.artifactStorage.has_secret_access_key ||
          !!body.secret_access_key?.trim(),
        updated_at: nowEpoch(),
      }
      return json({ settings: { ...demoState.artifactStorage } })
    }),
  ),

  demoApi.getInstancePreferences(
    instanceOnly('instance_settings:read', 150, () =>
      json({ preferences: demoState.preferences }),
    ),
  ),

  demoApi.updateInstancePreferences(
    instanceOnly('instance_settings:write', 300, async ({ request }) => {
      const body = await parseBody(request, preferencesSchema)
      const prev = demoState.preferences
      demoState.preferences = {
        ...prev,
        key_storage_mode: body.key_storage_mode,
        runtime_mode: body.runtime_mode ?? prev.runtime_mode,
        remote_auth_mode: body.remote_auth_mode ?? prev.remote_auth_mode,
        direct_macos_runner_paused:
          body.direct_macos_runner_paused ?? prev.direct_macos_runner_paused,
        mcp_enabled: body.mcp_enabled ?? prev.mcp_enabled,
        updated_at: nowEpoch(),
      }
      return json({ preferences: { ...demoState.preferences } })
    }),
  ),

  demoApi.getExternalAccessPreflight(async ({ request }) => {
    await demoDelay(200)
    return json(buildPreflight(new URL(request.url).origin))
  }),

  demoApi.getExternalAccessNetworkSettings(async ({ request }) => {
    await demoDelay(150)
    ensureExternalAccessDefaults(new URL(request.url).origin)
    return json({ settings: demoState.externalAccessNetwork })
  }),

  demoApi.updateExternalAccessNetworkSettings(
    instanceOnly('instance_settings:write', 250, async ({ request }) => {
      const body = await parseBody(request, networkSchema)
      demoState.externalAccessNetwork = {
        ...demoState.externalAccessNetwork,
        public_url: body.public_url,
        artifact_delivery_url: body.artifact_delivery_url,
        allowed_origins: body.allowed_origins,
        source: 'database',
        updated_at: nowEpoch(),
      }
      return json({ settings: demoState.externalAccessNetwork })
    }),
  ),

  demoApi.getExternalAccessTrustedProxySettings(async () => {
    await demoDelay(150)
    return json({ settings: demoState.trustedProxy })
  }),

  demoApi.updateExternalAccessTrustedProxySettings(
    instanceOnly('instance_settings:write', 250, async ({ request }) => {
      const body = await parseBody(request, trustedProxySchema)
      const prev = demoState.trustedProxy
      demoState.trustedProxy = {
        ...prev,
        user_email_header: body.user_email_header ?? prev.user_email_header,
        trusted_proxy_cidrs:
          body.trusted_proxy_cidrs ?? prev.trusted_proxy_cidrs,
        has_shared_secret: prev.has_shared_secret || !!body.shared_secret,
        has_warpgate_ticket:
          body.warpgate_ticket === ''
            ? false
            : prev.has_warpgate_ticket || !!body.warpgate_ticket,
        warpgate_ticket_source:
          body.warpgate_ticket === ''
            ? undefined
            : body.warpgate_ticket
              ? 'database'
              : prev.warpgate_ticket_source,
        updated_at: nowEpoch(),
      }
      return json({ settings: demoState.trustedProxy })
    }),
  ),

  demoApi.getExternalAccessOidc(async () => {
    await demoDelay(150)
    if (!demoState.oidc.configured) {
      return demoError(
        'No OIDC provider is configured',
        'oidc_not_configured',
        404,
      )
    }
    const base = demoState.oidc.issuer.replace(/\/$/, '')
    return json({
      issuer_url: demoState.oidc.issuer,
      client_id: demoState.oidc.clientId,
      has_client_secret: demoState.oidc.hasClientSecret,
      authorization_endpoint: `${base}/o/oauth2/v2/auth`,
      token_endpoint: `${base}/token`,
      userinfo_endpoint: `${base}/userinfo`,
      jwks_uri: `${base}/jwks`,
      configured_at: demoState.oidc.configuredAt,
    })
  }),

  demoApi.configureExternalAccessOidc(
    instanceOnly('instance_settings:write', 250, async ({ request }) => {
      const body = await parseBody(request, oidcSchema)
      Object.assign(demoState.oidc, {
        configured: true,
        issuer: body.issuer_url ?? demoState.oidc.issuer,
        clientId: body.client_id ?? demoState.oidc.clientId,
        hasClientSecret: demoState.oidc.hasClientSecret || !!body.client_secret,
        configuredAt: nowEpoch(),
      })
      return json({
        discovered_issuer: demoState.oidc.issuer,
        has_client_secret: demoState.oidc.hasClientSecret,
        configured_at: demoState.oidc.configuredAt,
      })
    }),
  ),
]
