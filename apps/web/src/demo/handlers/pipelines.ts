import { demoApi } from './api'
import * as z from 'zod'
import { PIPELINE_IDS, ago } from '../seed'
import { SIGNING_IDENTITY_IDS } from '../data/signing-identities'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { demoState } from '../state'
import { parseDemoJsonObject } from '../request'
import { demoPipelineWorkflows } from '../pipeline-workflows'
import {
  demoRepositoryConfigFiles,
  withDemoHealth,
} from '../repository-config-files'
import {
  DEMO_SHARED_KEY_ID,
  demoSharedKeySummary,
  setDemoSharedKeyUsage,
} from './store-credentials'
import { demoAppHasAppStoreKey } from './stores'
import {
  deleteBuildsFor,
  demoDelay,
  demoError,
  demoNotFound,
  json,
  parseBody,
  pipelineOnly,
  pipelineProjectId,
  projectOnly,
  projectRead,
  safeParseBody,
  uid,
} from './helpers'
import type { JsonObject } from '../json'
import type {
  CreatePipelineRequest,
  Pipeline,
  UpdatePipelineAndroidSigningRequest,
  UpdatePipelineRequest,
} from '@oore/client/models'

const strs = z.array(z.string())
const executionConfigSchema = z.object({
  platforms: z.array(z.enum(['android', 'ios', 'macos'])),
  flutter_version: z.string().nullish(),
  commands: z.object({ pre_build: strs, build: strs, post_build: strs }),
  platform_build_args: z
    .object({ android: strs, ios: strs, macos: strs })
    .optional(),
  platform_commands: z
    .object({
      android: z.string().nullish(),
      ios: z.string().nullish(),
      macos: z.string().nullish(),
    })
    .optional(),
  env: z.array(z.object({ key: z.string(), value: z.string() })).optional(),
  artifact_patterns: strs,
  build_number_offset: z.number().int().optional(),
  runs_on: strs.optional(),
  isolation: z.enum(['host', 'vm']).optional(),
})
const pipelineFields = {
  config_path: z.string().nullish(),
  config_path_explicit: z.boolean().nullish(),
  execution_config: executionConfigSchema.nullish(),
  trigger_config: z
    .object({
      events: strs,
      branches: strs,
      tags: strs.optional(),
      paths: strs.optional(),
      paths_ignore: strs.optional(),
      schedules: z
        .array(z.object({ cron: z.string(), branch: z.string().nullish() }))
        .optional(),
    })
    .nullish(),
  concurrency: z
    .object({
      cancel_previous: z.boolean(),
      max_concurrent: z.number().nullish(),
    })
    .nullish(),
  timeout_minutes: z.number().int().nullish(),
  approval: z
    .object({
      required: z.boolean(),
      events: strs.optional(),
      expires_after_hours: z.number().int().min(0).nullish(),
    })
    .nullish(),
  size_budget: z
    .object({
      mode: z.enum(['warn', 'fail']),
      rules: z.array(
        z.object({
          kind: z.string(),
          max_bytes: z.number().nullish(),
          max_increase_bytes: z.number().nullish(),
          max_increase_percent: z.number().nullish(),
        }),
      ),
    })
    .nullish(),
  workflow: z.string().nullish(),
}
const createPipelineSchema = z.toZod<CreatePipelineRequest>()(
  z.object({ name: z.string(), ...pipelineFields }),
)
const updatePipelineSchema = z.toZod<UpdatePipelineRequest>()(
  z.object({
    name: z.string().nullish(),
    enabled: z.boolean().nullish(),
    ...pipelineFields,
  }),
)

const androidSigningInputSchema = z.object({
  enabled: z.boolean().optional(),
  identity_id: z.string().nullish(),
  keystore_filename: z.string().nullish(),
  keystore_base64: z.string().nullish(),
  store_password: z.string().nullish(),
  key_alias: z.string().nullish(),
  key_password: z.string().nullish(),
})
const androidSigningRequestSchema =
  z.toZod<UpdatePipelineAndroidSigningRequest>()(
    z.object({
      debug: androidSigningInputSchema.nullish(),
      release: androidSigningInputSchema.nullish(),
    }),
  )
const jsonObjectSchema = z.record(z.string(), z.json())

const parseIntQuery = (v: string | null): number | null =>
  v === null ? null : /^-?\d+$/.test(v) ? Number(v) : Number.NaN

interface IosSigningFixtures {
  [pipelineId: string]: JsonObject | undefined
}
const iosSigningByPipeline: IosSigningFixtures = {
  [PIPELINE_IDS.shopIos]: {
    enabled: true,
    mode: 'api',
    export_method: 'ad_hoc',
    team_id: 'A1B2C3D4E5',
    bundle_ids: ['com.example.fluttershop'],
    has_p12: false,
    has_p12_password: false,
    has_api_key: true,
    api_key_id: 'K9X7Y2Z1AB',
    api_issuer_id: '57246542-96fe-1a63-e053-0824d011072a',
    provisioning_profiles: [
      {
        bundle_id: 'com.example.fluttershop',
        has_profile: true,
        profile_filename: 'FlutterShop_AdHoc.mobileprovision',
        profile_uuid: 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890',
        profile_name: 'FlutterShop Ad Hoc',
        expires_at: ago(-365 * 86400),
      },
    ],
    updated_at: ago(86400 * 3),
  },
  [PIPELINE_IDS.paymentsAll]: {
    enabled: true,
    mode: 'manual',
    export_method: 'app_store',
    team_id: 'A1B2C3D4E5',
    bundle_ids: ['com.acme.coin', 'com.acme.coin.widgets'],
    identity_id: SIGNING_IDENTITY_IDS.coinAppStore,
    identity_name: 'coin-app-store',
    has_p12: false,
    has_p12_password: false,
    has_api_key: true,
    api_key_id: 'M3N4P5Q6RS',
    api_issuer_id: '69d2de96-0000-47e3-e053-0824d011072a',
    shared_api_key_id: DEMO_SHARED_KEY_ID,
    provisioning_profiles: [],
    updated_at: ago(86400 * 7),
  },
}

export const demoAppStorePublishEnabled = (pipelineId: string): boolean =>
  demoState.appStoreConfigs.get(pipelineId)?.config.enabled === true

const appStoreConfigSchema = z.object({
  enabled: z.boolean(),
  destination: z.enum(['testflight', 'app_store']),
  testflight_groups: z.array(z.string().min(1).max(128)).max(20),
  release_notes: z
    .array(z.object({ locale: z.string().min(1), whats_new: z.string() }))
    .max(40),
  uses_non_exempt_encryption: z.boolean(),
  submit_for_review: z.boolean(),
  phased_release: z.boolean(),
  release_type: z.enum(['after_approval', 'manual', 'scheduled']).optional(),
  earliest_release_date: z.string().nullish(),
  release_notes_dir: z.string().nullish(),
  listing_dir: z.string().nullish(),
  cancel_previous_submission: z.boolean().optional(),
  preflight: z.enum(['auto', 'block', 'warn', 'off']).optional(),
  upload_with_signing_key: z.boolean().optional(),
})
const iosSigningSummarySchema = z.object({
  enabled: z.boolean().optional(),
  export_method: z.string().optional(),
  has_api_key: z.boolean().optional(),
  shared_api_key_id: z.string().optional(),
})

export const demoPipelineIosSigning = (pipelineId: string): JsonObject =>
  demoState.iosSigning[pipelineId] ?? iosSigningByPipeline[pipelineId] ?? {}

function pickedIdentity(
  projectId: string | null,
  id: string | null | undefined,
) {
  if (id == null) return undefined
  if (id === '') return { identity: undefined }
  const identity = demoState.signingIdentities.find(
    (c) => c.project_id === projectId && c.id === id,
  )
  return identity ? { identity } : null
}

const unsignedAndroid = (build_type: 'debug' | 'release') => ({
  build_type,
  enabled: false,
  has_keystore: false,
  has_store_password: false,
  has_key_password: false,
})

const storedIosSigning = (id: string) =>
  iosSigningSummarySchema.parse(demoPipelineIosSigning(id))

setDemoSharedKeyUsage(
  (keyId) =>
    demoState.pipelines.filter(
      (p) => storedIosSigning(p.id).shared_api_key_id === keyId,
    ).length,
)

function iosSigningResponse(data: JsonObject) {
  const { shared_api_key_id: sharedKeyId, ...rest } = data
  const id = z.string().safeParse(sharedKeyId).data
  const sharedKey = id ? demoSharedKeySummary(id) : undefined
  return sharedKey ? { ...rest, shared_api_key: sharedKey } : rest
}

function appStoreResponse(pipelineId: string) {
  const signing = storedIosSigning(pipelineId)
  const saved = demoState.appStoreConfigs.get(pipelineId)
  return {
    pipeline_id: pipelineId,
    config: saved?.config ?? {
      enabled: false,
      destination: 'testflight' as const,
      testflight_groups: [],
      release_notes: [],
      uses_non_exempt_encryption: false,
      submit_for_review: false,
      phased_release: false,
    },
    updated_at: saved?.updated_at,
    has_api_key:
      (demoAppHasAppStoreKey(pipelineId) &&
        !saved?.config.upload_with_signing_key) ||
      !!signing.has_api_key ||
      !!signing.shared_api_key_id,
    app_store_export:
      (signing.enabled ?? false) && signing.export_method === 'app_store',
  }
}

function findVisiblePipeline(request: Request, pipelineId: string) {
  const pipeline = demoState.pipelines.find((p) => p.id === pipelineId)
  return pipeline &&
    getDemoProjectRole(getDemoPersonaFromRequest(request), pipeline.project_id)
    ? pipeline
    : null
}

export const pipelineHandlers = [
  demoApi.listPipelines(
    projectRead(150, ({ request }, projectId) => {
      const sp = new URL(request.url).searchParams
      const sort = sp.get('sort') ?? 'created_at'
      if (sort !== 'created_at' && sort !== 'name')
        return demoError('sort must be created_at or name', 'invalid_input')
      const dir = sp.get('direction') ?? 'desc'
      if (dir !== 'asc' && dir !== 'desc')
        return demoError('direction must be asc or desc', 'invalid_input')
      const reqLimit = parseIntQuery(sp.get('limit'))
      const reqOffset = parseIntQuery(sp.get('offset'))
      if (Number.isNaN(reqLimit) || Number.isNaN(reqOffset)) {
        return demoError('limit and offset must be integers', 'invalid_input')
      }
      const search = sp.get('search')?.trim().toLowerCase()
      const filtered = demoState.pipelines.filter(
        (p) =>
          p.project_id === projectId &&
          (!search || p.name.toLowerCase().includes(search)),
      )
      const factor = dir === 'asc' ? 1 : -1
      const sorted = [...filtered].sort((l, r) => {
        const primary =
          sort === 'name'
            ? l.name.localeCompare(r.name, undefined, { sensitivity: 'base' })
            : l.created_at - r.created_at
        return (primary || l.id.localeCompare(r.id)) * factor
      })
      const offset = Math.max(0, reqOffset ?? 0)
      const limit = Math.min(reqLimit ?? 50, 200)
      const page =
        limit < 0 ? sorted.slice(offset) : sorted.slice(offset, offset + limit)
      return json({
        pipelines: page.map(withDemoHealth),
        total: filtered.length,
      })
    }),
  ),

  demoApi.listRepositoryConfigFiles(
    projectRead(150, (_, projectId) =>
      json(demoRepositoryConfigFiles(projectId)),
    ),
  ),

  demoApi.listPipelineWorkflows(async ({ params, request }) => {
    await demoDelay(200)
    const pipeline = findVisiblePipeline(request, String(params.pipeline_id))
    if (!pipeline) return demoNotFound('Pipeline')
    return json(
      demoPipelineWorkflows(
        pipeline,
        new URL(request.url).searchParams.get('ref'),
      ),
    )
  }),

  demoApi.getPipeline(async ({ params, request }) => {
    await demoDelay(150)
    const pipeline = findVisiblePipeline(request, String(params.pipeline_id))
    if (!pipeline) return demoNotFound('Pipeline')
    return json({
      pipeline: withDemoHealth(pipeline),
      build_count: demoState.builds.filter((b) => b.pipeline_id === pipeline.id)
        .length,
    })
  }),

  demoApi.createPipeline(
    projectOnly('pipelines:write', 300, async ({ request }, projectId) => {
      const body = await parseBody(request, createPipelineSchema)
      const now = ago(0)
      const pipeline: Pipeline = {
        id: uid('pipe-demo-new'),
        project_id: projectId,
        name: body.name,
        config_path: body.config_path ?? '.oore.yaml',
        config_path_explicit: true,
        execution_config: body.execution_config ?? {
          platforms: ['android'],
          commands: { pre_build: [], build: [], post_build: [] },
          artifact_patterns: [],
        },
        trigger_config: body.trigger_config ?? { events: [], branches: [] },
        concurrency: body.concurrency ?? {
          cancel_previous: false,
          max_concurrent: null,
        },
        timeout_minutes: body.timeout_minutes ?? 60,
        approval: body.approval ?? { required: false, events: [] },
        size_budget: body.size_budget ?? { mode: 'warn', rules: [] },
        workflow: body.workflow ?? null,
        enabled: true,
        created_at: now,
        updated_at: now,
      }
      demoState.pipelines.unshift(pipeline)
      return json({ pipeline: withDemoHealth(pipeline) }, 201)
    }),
  ),

  demoApi.updatePipeline(
    pipelineOnly('pipelines:write', 200, async ({ request }, id) => {
      const body = await parseBody(request, updatePipelineSchema)
      const pipeline = demoState.pipelines.find((p) => p.id === id)
      if (!pipeline) return demoNotFound('Pipeline')
      Object.assign(pipeline, body, {
        config_path_explicit: true,
        updated_at: ago(0),
      })
      return json({ pipeline: withDemoHealth(pipeline) })
    }),
  ),

  demoApi.deletePipeline(
    pipelineOnly('pipelines:delete', 200, (_, id) => {
      demoState.pipelines = demoState.pipelines.filter((p) => p.id !== id)
      deleteBuildsFor((b) => b.pipeline_id === id)
      delete demoState.androidSigning[id]
      delete demoState.iosSigning[id]
      return json({ ok: true })
    }),
  ),

  demoApi.getPipelineAndroidSigning(async ({ params }) => {
    await demoDelay(150)
    const id = String(params.pipeline_id)
    return json(
      demoState.androidSigning[id] ?? {
        pipeline_id: id,
        debug: unsignedAndroid('debug'),
        release: unsignedAndroid('release'),
      },
    )
  }),

  demoApi.updatePipelineAndroidSigning(
    pipelineOnly('pipelines:write', 300, async ({ request }, id) => {
      const body = await parseBody(request, androidSigningRequestSchema)
      const existing = demoState.androidSigning[id] ?? {}
      const signing: JsonObject = { pipeline_id: id }
      for (const buildType of ['debug', 'release'] as const) {
        const stored = jsonObjectSchema.safeParse(existing[buildType]).data ?? {
          ...unsignedAndroid(buildType),
        }
        const input = body[buildType]
        if (!input) {
          signing[buildType] = stored
          continue
        }
        const picked = pickedIdentity(pipelineProjectId(id), input.identity_id)
        if (picked === null)
          return demoError(
            "The signing identity is not in this app's signing library",
            'invalid_input',
          )
        const profile: JsonObject = {
          ...stored,
          enabled: input.enabled ?? false,
          updated_at: ago(0),
        }
        if (picked?.identity) {
          profile.identity_id = picked.identity.id
          profile.identity_name = picked.identity.name
        } else if (picked) {
          delete profile.identity_id
          delete profile.identity_name
        }
        signing[buildType] = profile
      }
      demoState.androidSigning[id] = signing
      return json(signing)
    }),
  ),

  demoApi.getPipelineIosSigning(async ({ params }) => {
    await demoDelay(150)
    const id = String(params.pipeline_id)
    const data =
      demoState.iosSigning[id] ??
      (iosSigningByPipeline[id]
        ? structuredClone(iosSigningByPipeline[id])
        : undefined)
    if (data) {
      demoState.iosSigning[id] = data
      return json(iosSigningResponse({ pipeline_id: id, ...data }))
    }
    return json({
      pipeline_id: id,
      enabled: false,
      mode: 'manual',
      export_method: 'ad_hoc',
      team_id: null,
      bundle_ids: [],
      has_p12: false,
      has_p12_password: false,
      has_api_key: false,
      api_key_id: null,
      api_issuer_id: null,
      provisioning_profiles: [],
    })
  }),

  demoApi.updatePipelineIosSigning(
    pipelineOnly('pipelines:write', 300, async ({ request }, id) => {
      const body = await parseDemoJsonObject(request)
      const existing = demoPipelineIosSigning(id)
      const methodChanged =
        body.export_method != null &&
        body.export_method !== (existing.export_method ?? 'ad_hoc')
      const {
        shared_api_key_id: rawSharedKeyId,
        identity_id: rawIdentityId,
        ...changes
      } = body
      const sharedKeyId = z.string().optional().parse(rawSharedKeyId)
      const picked =
        changes.mode === 'manual'
          ? pickedIdentity(
              pipelineProjectId(id),
              z.string().nullish().parse(rawIdentityId),
            )
          : { identity: undefined }
      if (picked === null)
        return demoError(
          "The signing identity is not in this app's signing library",
          'invalid_input',
        )
      const merged: JsonObject = {
        pipeline_id: id,
        ...existing,
        ...changes,
        updated_at: ago(0),
      }
      if (picked) {
        if (picked.identity) {
          merged.identity_id = picked.identity.id
          merged.identity_name = picked.identity.name
        } else {
          delete merged.identity_id
          delete merged.identity_name
        }
      }
      const identity = picked?.identity
      if (identity) {
        merged.team_id = identity.team_id ?? null
        merged.export_method = identity.export_method ?? 'ad_hoc'
        merged.bundle_ids = (identity.profiles ?? []).map((p) => p.bundle_id)
      } else if (merged.identity_id) {
        merged.team_id = existing.team_id ?? null
        merged.export_method = existing.export_method ?? 'ad_hoc'
        merged.bundle_ids = existing.bundle_ids ?? []
      }
      if (sharedKeyId === '') delete merged.shared_api_key_id
      else if (sharedKeyId) merged.shared_api_key_id = sharedKeyId
      if (methodChanged) merged.provisioning_profiles = []
      demoState.iosSigning[id] = merged
      return json(iosSigningResponse(merged))
    }),
  ),

  demoApi.getPipelineAppStorePublish(async ({ params }) => {
    await demoDelay(120)
    return json(appStoreResponse(String(params.pipeline_id)))
  }),

  demoApi.updatePipelineAppStorePublish(
    pipelineOnly('pipelines:write', 200, async ({ request }, id) => {
      const parsed = await safeParseBody(
        request,
        appStoreConfigSchema,
        'invalid_publish_config',
      )
      if ('error' in parsed) return parsed.error
      const current = appStoreResponse(id)
      if (parsed.data.enabled && !current.app_store_export) {
        return demoError(
          'App Store publishing needs iOS signing with the App Store export method.',
          'invalid_publish_config',
        )
      }
      if (parsed.data.enabled && !current.has_api_key) {
        return demoError(
          "Connect App Store Connect in the app's Stores, or add an API key in iOS signing, before publishing",
          'invalid_publish_config',
        )
      }
      demoState.appStoreConfigs.set(id, {
        config: parsed.data,
        updated_at: ago(0),
      })
      return json(appStoreResponse(id))
    }),
  ),

  demoApi.syncPipelineIosSigning(
    pipelineOnly('pipelines:write', 500, (_, id) =>
      json({ pipeline_id: id, updated_profiles: 1, warnings: [] }),
    ),
  ),
]
