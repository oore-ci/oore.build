import { HttpResponse, delay, http } from 'msw'
import * as z from 'zod'

import type {
  GooglePlayCredentialsTestResponse as GooglePlayCredentialsTest,
  PipelineGooglePlayPublishResponse as GooglePlayPublishResponse,
  SecretSummary,
} from '@oore/client/models'
import {
  requireDemoInstancePermission,
  requireDemoProjectPermission,
} from '../authorization'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { PIPELINE_IDS } from '../seed'
import { demoState } from '../state'
import { demoError, demoNotFound, nowEpoch, pipelineProjectId } from './helpers'
import { demoAppPlaySecret } from './stores'

// One set of resolvers serves all three secret scopes, so these match the
// daemon routes directly instead of using one generated handler per scope.

const secretInputSchema = z.object({
  name: z.string().optional(),
  value: z.string().min(1),
})

// Anyone with a role on the project can list its secret names.
export function requireDemoProjectRead(request: Request, projectId: string) {
  const persona = getDemoPersonaFromRequest(request)
  if (persona.role === 'owner' || persona.role === 'admin') return null
  return getDemoProjectRole(persona, projectId) ? null : demoNotFound('Project')
}

type Scope =
  | { scope: 'instance' }
  | { scope: 'project'; projectId: string }
  | { scope: 'pipeline'; pipelineId: string; projectId: string }

function matches(secret: SecretSummary, scope: Scope) {
  if (secret.scope !== scope.scope) return false
  if (scope.scope === 'project') return secret.project_id === scope.projectId
  if (scope.scope === 'pipeline') {
    return secret.pipeline_id === scope.pipelineId
  }
  return true
}

function authorize(request: Request, scope: Scope, write: boolean) {
  if (scope.scope === 'instance') {
    return requireDemoInstancePermission(
      request,
      write ? 'instance_settings:write' : 'instance_settings:read',
    )
  }
  return write
    ? requireDemoProjectPermission(request, scope.projectId, 'pipelines:write')
    : requireDemoProjectRead(request, scope.projectId)
}

function resolveScope(params: {
  pipelineId?: string | ReadonlyArray<string>
  projectId?: string | ReadonlyArray<string>
}): Scope | null {
  const projectId = z.string().safeParse(params.projectId).data
  const pipelineId = z.string().safeParse(params.pipelineId).data
  if (pipelineId) {
    const owner = pipelineProjectId(pipelineId)
    return owner ? { scope: 'pipeline', pipelineId, projectId: owner } : null
  }
  if (projectId) return { scope: 'project', projectId }
  return { scope: 'instance' }
}

function secretHandlers(base: string) {
  return [
    http.get(`*${base}`, async ({ params, request }) => {
      await delay(120)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, false)
      if (denied) return denied
      return HttpResponse.json({
        secrets: demoState.secrets.filter((secret) => matches(secret, scope)),
      })
    }),
    http.post(`*${base}`, async ({ params, request }) => {
      await delay(200)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, true)
      if (denied) return denied
      const body = secretInputSchema.parse(await request.json())
      const name = body.name?.trim() ?? ''
      if (demoState.secrets.some((s) => s.name === name && matches(s, scope))) {
        return demoError(
          `Secret '${name}' already exists in this scope; rotate it instead`,
          'secret_exists',
          409,
        )
      }
      const now = nowEpoch()
      const secret: SecretSummary = {
        name,
        scope: scope.scope,
        project_id: scope.scope === 'instance' ? undefined : scope.projectId,
        pipeline_id: scope.scope === 'pipeline' ? scope.pipelineId : undefined,
        created_at: now,
        updated_at: now,
      }
      demoState.secrets.push(secret)
      return HttpResponse.json({ secret }, { status: 201 })
    }),
    http.put(`*${base}/:name`, async ({ params, request }) => {
      await delay(200)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, true)
      if (denied) return denied
      secretInputSchema.parse(await request.json())
      const secret = demoState.secrets.find(
        (s) => s.name === params.name && matches(s, scope),
      )
      if (!secret) return demoNotFound('Secret')
      secret.updated_at = nowEpoch()
      return HttpResponse.json({ secret })
    }),
    http.delete(`*${base}/:name`, async ({ params, request }) => {
      await delay(150)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, true)
      if (denied) return denied
      const index = demoState.secrets.findIndex(
        (s) => s.name === params.name && matches(s, scope),
      )
      if (index < 0) return demoNotFound('Secret')
      demoState.secrets.splice(index, 1)
      return HttpResponse.json({ ok: true })
    }),
  ]
}

function secretVisible(name: string | undefined, pipelineId: string) {
  const projectId = pipelineProjectId(pipelineId)
  return demoState.secrets.some(
    (secret) =>
      secret.name === name &&
      (secret.scope === 'instance' ||
        (secret.scope === 'project' && secret.project_id === projectId) ||
        secret.pipeline_id === pipelineId),
  )
}

/** Whether the pipeline uploads to Google Play. */
export function demoPlayPublishEnabled(pipelineId: string): boolean {
  return demoState.playConfigs.get(pipelineId)?.config.enabled === true
}

function playResponse(pipelineId: string): GooglePlayPublishResponse {
  const saved = demoState.playConfigs.get(pipelineId)
  return {
    pipeline_id: pipelineId,
    config: saved?.config,
    updated_at: saved?.updated_at,
    service_account_secret_present: secretVisible(
      saved?.config.service_account_secret || demoAppPlaySecret(pipelineId),
      pipelineId,
    ),
    last_credentials_check: demoState.playChecks.get(pipelineId),
  }
}

const playCredentialsTestSchema = z.object({
  service_account_secret: z.string(),
  package_name: z.string().nullish(),
})

/** Mirrors the daemon's checks against the demo secrets. */
function playCredentialsTest(
  pipelineId: string,
  body: z.infer<typeof playCredentialsTestSchema>,
): GooglePlayCredentialsTest {
  const secret = body.service_account_secret.trim()
  const packageName =
    body.package_name?.trim() ||
    demoState.playConfigs.get(pipelineId)?.config.package_name ||
    (pipelineId === PIPELINE_IDS.shopAndroid
      ? 'build.oore.demo.shop'
      : undefined)
  const email = 'oore-publisher@oore-demo.iam.gserviceaccount.com'
  const checked_at = nowEpoch()
  const service_account_secret = secret
  if (!secretVisible(secret, pipelineId)) {
    return {
      ok: false,
      service_account_secret,
      message: `No secret named ${secret} is visible to this pipeline. Add it to the pipeline, its project or the instance.`,
      package_name: packageName,
      checked_at,
    }
  }
  // Only this demo secret holds a service account key.
  if (secret !== 'PLAY_SERVICE_ACCOUNT') {
    return {
      ok: false,
      service_account_secret,
      message: `${secret} does not hold a Google service account JSON key. Store the whole key file downloaded from Google Cloud.`,
      package_name: packageName,
      checked_at,
    }
  }
  if (!packageName) {
    return {
      ok: false,
      service_account_secret,
      message:
        'Google accepted the key, but Oore does not know which app to check yet. Set the expected package under Advanced, then test again.',
      service_account_email: email,
      checked_at,
    }
  }
  return {
    ok: true,
    service_account_secret,
    message: `${email} can publish ${packageName} on Google Play.`,
    package_name: packageName,
    service_account_email: email,
    checked_at,
  }
}

const playConfigSchema = z.object({
  enabled: z.boolean(),
  // Empty follows the app's Google Play connection.
  service_account_secret: z.string(),
  package_name: z.string().nullish(),
  track: z.string().min(1),
  rollout_percent: z.number().nullish(),
  draft: z.boolean(),
  release_notes: z.enum(['none', 'changelog', 'repo_files']),
  release_notes_locale: z.string(),
  release_notes_dir: z.string().nullish(),
  listing_dir: z.string().nullish(),
  upload_mapping: z.boolean(),
  in_app_update_priority: z.number().int().min(0).max(5).nullish(),
})

export const secretHandlersList = [
  ...secretHandlers('/v1/secrets'),
  ...secretHandlers('/v1/projects/:projectId/secrets'),
  ...secretHandlers('/v1/pipelines/:pipelineId/secrets'),
  http.get(
    '*/v1/pipelines/:pipelineId/publish/google-play',
    async ({ params, request }) => {
      await delay(120)
      const pipelineId = z.string().parse(params.pipelineId)
      const projectId = pipelineProjectId(pipelineId)
      if (!projectId) return demoNotFound('Pipeline')
      const denied = requireDemoProjectRead(request, projectId)
      if (denied) return denied
      return HttpResponse.json(playResponse(pipelineId))
    },
  ),
  http.put(
    '*/v1/pipelines/:pipelineId/publish/google-play',
    async ({ params, request }) => {
      await delay(200)
      const pipelineId = z.string().parse(params.pipelineId)
      const projectId = pipelineProjectId(pipelineId)
      if (!projectId) return demoNotFound('Pipeline')
      const denied = requireDemoProjectPermission(
        request,
        projectId,
        'pipelines:write',
      )
      if (denied) return denied
      const parsed = playConfigSchema.safeParse(await request.json())
      if (!parsed.success) {
        return demoError(parsed.error.message, 'invalid_publish_config')
      }
      if (
        !parsed.data.service_account_secret.trim() &&
        !demoAppPlaySecret(pipelineId)
      ) {
        return demoError(
          "service_account_secret is required until the app's Google Play store is connected",
          'invalid_publish_config',
        )
      }
      demoState.playConfigs.set(pipelineId, {
        config: parsed.data,
        updated_at: nowEpoch(),
      })
      return HttpResponse.json(playResponse(pipelineId))
    },
  ),
  http.post(
    '*/v1/pipelines/:pipelineId/publish/google-play/test-credentials',
    async ({ params, request }) => {
      await delay(600)
      const pipelineId = z.string().parse(params.pipelineId)
      const projectId = pipelineProjectId(pipelineId)
      if (!projectId) return demoNotFound('Pipeline')
      const denied = requireDemoProjectPermission(
        request,
        projectId,
        'pipelines:write',
      )
      if (denied) return denied
      const body = playCredentialsTestSchema.parse(await request.json())
      const result = playCredentialsTest(pipelineId, body)
      if (secretVisible(result.service_account_secret, pipelineId)) {
        demoState.playChecks.set(pipelineId, result)
      }
      return HttpResponse.json(result)
    },
  ),
]
