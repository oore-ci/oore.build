import { http } from 'msw'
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
  json,
  nowEpoch,
  parseBody,
  pipelineProjectId,
  requirePipelinePermission,
  requireProjectRead,
  safeParseBody,
  type DemoCtx,
} from './helpers'
import { demoAppPlaySecret } from './stores'

const secretInputSchema = z.object({
  name: z.string().optional(),
  value: z.string().min(1),
})
const playCredentialsTestSchema = z.object({
  service_account_secret: z.string(),
  package_name: z.string().nullish(),
})
const playConfigSchema = z.object({
  enabled: z.boolean(),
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

type Scope =
  | { scope: 'instance' }
  | { scope: 'project'; projectId: string }
  | { scope: 'pipeline'; pipelineId: string; projectId: string }

const matches = (s: SecretSummary, scope: Scope) =>
  s.scope === scope.scope &&
  (scope.scope === 'instance' ||
    (scope.scope === 'project'
      ? s.project_id === scope.projectId
      : s.pipeline_id === scope.pipelineId))

function resolveScope(params: DemoCtx['params']): Scope | null {
  const projectId = z.string().safeParse(params.projectId).data
  const pipelineId = z.string().safeParse(params.pipelineId).data
  if (pipelineId) {
    const owner = pipelineProjectId(pipelineId)
    return owner ? { scope: 'pipeline', pipelineId, projectId: owner } : null
  }
  return projectId ? { scope: 'project', projectId } : { scope: 'instance' }
}

const scopedSecret =
  (
    write: boolean,
    ms: number,
    fn: (ctx: DemoCtx, scope: Scope) => Response | Promise<Response>,
  ) =>
  async (ctx: DemoCtx) => {
    await demoDelay(ms)
    const scope = resolveScope(ctx.params)
    if (!scope) return demoNotFound('Pipeline')
    const denied =
      scope.scope === 'instance'
        ? requireDemoInstancePermission(
            ctx.request,
            write ? 'instance_settings:write' : 'instance_settings:read',
          )
        : write
          ? requireDemoProjectPermission(
              ctx.request,
              scope.projectId,
              'pipelines:write',
            )
          : requireProjectRead(ctx.request, scope.projectId)
    return denied ?? fn(ctx, scope)
  }

const secretHandlers = (base: string) => [
  http.get(
    `*${base}`,
    scopedSecret(false, 120, (_, scope) =>
      json({ secrets: demoState.secrets.filter((s) => matches(s, scope)) }),
    ),
  ),
  http.post(
    `*${base}`,
    scopedSecret(true, 200, async ({ request }, scope) => {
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
      return json({ secret }, 201)
    }),
  ),
  http.put(
    `*${base}/:name`,
    scopedSecret(true, 200, async ({ params, request }, scope) => {
      await parseBody(request, secretInputSchema)
      const secret = demoState.secrets.find(
        (s) => s.name === params.name && matches(s, scope),
      )
      if (!secret) return demoNotFound('Secret')
      secret.updated_at = nowEpoch()
      return json({ secret })
    }),
  ),
  http.delete(
    `*${base}/:name`,
    scopedSecret(true, 150, ({ params }, scope) => {
      const idx = demoState.secrets.findIndex(
        (s) => s.name === params.name && matches(s, scope),
      )
      if (idx < 0) return demoNotFound('Secret')
      demoState.secrets.splice(idx, 1)
      return json({ ok: true })
    }),
  ),
]

function secretVisible(name: string | undefined, pipelineId: string) {
  const projectId = pipelineProjectId(pipelineId)
  return demoState.secrets.some(
    (s) =>
      s.name === name &&
      (s.scope === 'instance' ||
        (s.scope === 'project' && s.project_id === projectId) ||
        s.pipeline_id === pipelineId),
  )
}

export const demoPlayPublishEnabled = (pipelineId: string): boolean =>
  demoState.playConfigs.get(pipelineId)?.config.enabled === true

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

function playCredentialsTest(
  pipelineId: string,
  body: z.infer<typeof playCredentialsTestSchema>,
): GooglePlayCredentialsTest {
  const service_account_secret = body.service_account_secret.trim()
  const package_name =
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
      package_name,
    }
  }
  if (service_account_secret !== 'PLAY_SERVICE_ACCOUNT') {
    return {
      ...base,
      ok: false,
      message: `${service_account_secret} does not hold a Google service account JSON key. Store the whole key file downloaded from Google Cloud.`,
      package_name,
    }
  }
  if (!package_name) {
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
    message: `${email} can publish ${package_name} on Google Play.`,
    package_name,
    service_account_email: email,
  }
}

export const secretHandlersList = [
  ...secretHandlers('/v1/secrets'),
  ...secretHandlers('/v1/projects/:projectId/secrets'),
  ...secretHandlers('/v1/pipelines/:pipelineId/secrets'),
  http.get(
    '*/v1/pipelines/:pipelineId/publish/google-play',
    async ({ params, request }) => {
      await demoDelay(120)
      const id = z.string().parse(params.pipelineId)
      const projectId = pipelineProjectId(id)
      if (!projectId) return demoNotFound('Pipeline')
      return requireProjectRead(request, projectId) ?? json(playResponse(id))
    },
  ),
  http.put(
    '*/v1/pipelines/:pipelineId/publish/google-play',
    async ({ params, request }) => {
      await demoDelay(200)
      const id = z.string().parse(params.pipelineId)
      const denied = requirePipelinePermission(request, id, 'pipelines:write')
      if (denied) return denied
      const parsed = await safeParseBody(
        request,
        playConfigSchema,
        'invalid_publish_config',
      )
      if ('error' in parsed) return parsed.error
      if (
        !parsed.data.service_account_secret.trim() &&
        !demoAppPlaySecret(id)
      ) {
        return demoError(
          "service_account_secret is required until the app's Google Play store is connected",
          'invalid_publish_config',
        )
      }
      demoState.playConfigs.set(id, {
        config: parsed.data,
        updated_at: nowEpoch(),
      })
      return json(playResponse(id))
    },
  ),
  http.post(
    '*/v1/pipelines/:pipelineId/publish/google-play/test-credentials',
    async ({ params, request }) => {
      await demoDelay(600)
      const id = z.string().parse(params.pipelineId)
      const denied = requirePipelinePermission(request, id, 'pipelines:write')
      if (denied) return denied
      const result = playCredentialsTest(
        id,
        await parseBody(request, playCredentialsTestSchema),
      )
      if (secretVisible(result.service_account_secret, id))
        demoState.playChecks.set(id, result)
      return json(result)
    },
  ),
]
