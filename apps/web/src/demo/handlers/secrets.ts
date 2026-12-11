import { HttpResponse, http } from 'msw'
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
import { PIPELINE_IDS } from '../seed'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  demoNotFound,
  nowEpoch,
  parseBody,
  pipelineProjectId,
  requirePipelinePermission,
  requireProjectRead,
} from './helpers'
import { demoAppPlaySecret } from './stores'

// One set of resolvers serves all three secret scopes, so these match the
// daemon routes directly instead of using one generated handler per scope.

const secretInputSchema = z.object({
  name: z.string().optional(),
  value: z.string().min(1),
})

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
    : requireProjectRead(request, scope.projectId)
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
      await demoDelay(120)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, false)
      if (denied) return denied
      return HttpResponse.json({
        secrets: demoState.secrets.filter((secret) => matches(secret, scope)),
      })
    }),
    http.post(`*${base}`, async ({ params, request }) => {
      await demoDelay(200)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, true)
      if (denied) return denied
      const body = await parseBody(request, secretInputSchema)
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
      await demoDelay(200)
      const scope = resolveScope(params)
      if (!scope) return demoNotFound('Pipeline')
      const denied = authorize(request, scope, true)
      if (denied) return denied
      await parseBody(request, secretInputSchema)
      const secret = demoState.secrets.find(
        (s) => s.name === params.name && matches(s, scope),
      )
      if (!secret) return demoNotFound('Secret')
      secret.updated_at = nowEpoch()
      return HttpResponse.json({ secret })
    }),
    http.delete(`*${base}/:name`, async ({ params, request }) => {
      await demoDelay(150)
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
  const service_account_secret = body.service_account_secret.trim()
  const packageName =
    body.package_name?.trim() ||
    demoState.playConfigs.get(pipelineId)?.config.package_name ||
    (pipelineId === PIPELINE_IDS.shopAndroid
      ? 'build.oore.demo.shop'
      : undefined)
  const email = 'oore-publisher@oore-demo.iam.gserviceaccount.com'
  const base = { service_account_secret, checked_at: nowEpoch() }
  if (!secretVisible(service_account_secret, pipelineId)) {
    return {
      ...base,
      ok: false,
      message: `No secret named ${service_account_secret} is visible to this pipeline. Add it to the pipeline, its project or the instance.`,
      package_name: packageName,
    }
  }
  // Only this demo secret holds a service account key.
  if (service_account_secret !== 'PLAY_SERVICE_ACCOUNT') {
    return {
      ...base,
      ok: false,
      message: `${service_account_secret} does not hold a Google service account JSON key. Store the whole key file downloaded from Google Cloud.`,
      package_name: packageName,
    }
  }
  if (!packageName) {
    return {
      ...base,
      ok: false,
      message:
        'Google accepted the key, but Oore does not know which app to check yet. Set the expected package under Advanced, then test again.',
      service_account_email: email,
    }
  }
  return {
    ...base,
    ok: true,
    message: `${email} can publish ${packageName} on Google Play.`,
    package_name: packageName,
    service_account_email: email,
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
      await demoDelay(120)
      const pipelineId = z.string().parse(params.pipelineId)
      const projectId = pipelineProjectId(pipelineId)
      if (!projectId) return demoNotFound('Pipeline')
      const denied = requireProjectRead(request, projectId)
      if (denied) return denied
      return HttpResponse.json(playResponse(pipelineId))
    },
  ),
  http.put(
    '*/v1/pipelines/:pipelineId/publish/google-play',
    async ({ params, request }) => {
      await demoDelay(200)
      const pipelineId = z.string().parse(params.pipelineId)
      const denied = requirePipelinePermission(
        request,
        pipelineId,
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
      await demoDelay(600)
      const pipelineId = z.string().parse(params.pipelineId)
      const denied = requirePipelinePermission(
        request,
        pipelineId,
        'pipelines:write',
      )
      if (denied) return denied
      const body = await parseBody(request, playCredentialsTestSchema)
      const result = playCredentialsTest(pipelineId, body)
      if (secretVisible(result.service_account_secret, pipelineId)) {
        demoState.playChecks.set(pipelineId, result)
      }
      return HttpResponse.json(result)
    },
  ),
]
