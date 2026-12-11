import { HttpResponse } from 'msw'
import * as z from 'zod'

import type {
  SigningIdentity,
  SigningIdentityPipelineUse,
  SigningIdentityProfile,
} from '@oore/client/models'
import { SIGNING_IDENTITY_NAME } from '../rules'
import { requireDemoProjectPermission } from '../authorization'
import { ago } from '../seed'
import { demoState } from '../state'
import { demoApi } from './api'
import {
  demoDelay,
  demoError,
  demoNotFound,
  requireProjectRead,
} from './helpers'
import { demoPipelineIosSigning } from './pipelines'

const DEMO_TEAM_ID = 'A1B2C3D4E5'

const androidSchema = z.object({
  keystore_filename: z.string().trim().min(1),
  keystore_base64: z.string().trim().min(1),
  store_password: z.string().trim().min(1),
  key_alias: z.string().trim().min(1),
  key_password: z.string().trim().min(1),
})
const iosSchema = z.object({
  p12_filename: z.string().trim().min(1),
  p12_base64: z.string().trim().min(1),
  p12_password: z.string(),
  profiles: z
    .array(
      z.object({
        profile_filename: z.string().trim().min(1),
        profile_base64: z.string().trim().min(1),
      }),
    )
    .min(1, 'ios.profiles needs at least one provisioning profile'),
})
const createSchema = z.object({
  name: z.string(),
  kind: z.enum(['android_keystore', 'ios_distribution']),
  android: androidSchema.nullish(),
  ios: iosSchema.nullish(),
})
const updateSchema = z.object({
  name: z.string().nullish(),
  android: androidSchema.nullish(),
  ios: iosSchema.nullish(),
})

function withUses(identity: SigningIdentity): SigningIdentity {
  const used_by = demoState.pipelines
    .filter((pipeline) => pipeline.project_id === identity.project_id)
    .flatMap((pipeline) =>
      (demoState.workflowSettings[pipeline.id] ?? [])
        .filter(
          (entry) =>
            entry.android_identity_id === identity.id ||
            entry.ios_identity_id === identity.id,
        )
        .map((entry) => ({
          pipeline_id: pipeline.id,
          pipeline_name: pipeline.name,
          workflow: entry.workflow,
        })),
    )
  const used_by_pipelines = demoState.pipelines
    .filter((pipeline) => pipeline.project_id === identity.project_id)
    .flatMap((pipeline) => {
      const android = demoState.androidSigning[pipeline.id]
      const uses: Array<SigningIdentityPipelineUse> = []
      for (const buildType of ['release', 'debug'] as const) {
        const profile = pickSchema.safeParse(android?.[buildType]).data
        if (profile?.enabled && profile.identity_id === identity.id) {
          uses.push({
            pipeline_id: pipeline.id,
            pipeline_name: pipeline.name,
            build_type: buildType,
          })
        }
      }
      const ios = pickSchema.safeParse(demoPipelineIosSigning(pipeline.id)).data
      if (ios?.enabled && ios.identity_id === identity.id) {
        uses.push({ pipeline_id: pipeline.id, pipeline_name: pipeline.name })
      }
      return uses
    })
  return { ...identity, used_by, used_by_pipelines }
}

const pickSchema = z.object({
  enabled: z.boolean().optional(),
  identity_id: z.string().nullish(),
})

function normalizeName(name: string) {
  const trimmed = name.trim()
  return SIGNING_IDENTITY_NAME.test(trimmed) ? trimmed : undefined
}

/**
 * The demo cannot open certificates or profiles, so it reads what the
 * daemon would from the file names: "adhoc" or "ad-hoc" marks ad hoc
 * profiles, and a name like `com.acme.coin.mobileprovision` is the bundle.
 */
function summarize(
  kind: SigningIdentity['kind'],
  android?: z.infer<typeof androidSchema> | null,
  ios?: z.infer<typeof iosSchema> | null,
): { error: string } | { summary: Partial<SigningIdentity> } {
  if (kind === 'android_keystore') {
    if (!android || ios) {
      return {
        error: 'an android_keystore identity takes `android` and no `ios`',
      }
    }
    return {
      summary: {
        filename: android.keystore_filename,
        key_alias: android.key_alias,
      },
    }
  }
  if (!ios || android) {
    return {
      error: 'an ios_distribution identity takes `ios` and no `android`',
    }
  }
  const adHoc = ios.profiles.map((profile) =>
    /ad[-_ ]?hoc/i.test(profile.profile_filename),
  )
  if (adHoc.some(Boolean) && !adHoc.every(Boolean)) {
    return {
      error:
        'ios.profiles mixes ad hoc and App Store profiles; one identity exports one way',
    }
  }
  const profiles: Array<SigningIdentityProfile> = ios.profiles.map(
    (profile) => {
      const stem = profile.profile_filename.replace(/\.mobileprovision$/i, '')
      return {
        bundle_id: stem.includes('.') ? stem : `com.acme.${stem}`,
        profile_name: stem,
        expires_at: ago(-365 * 86_400),
      }
    },
  )
  return {
    summary: {
      filename: ios.p12_filename,
      team_id: DEMO_TEAM_ID,
      export_method: adHoc[0] ? 'ad_hoc' : 'app_store',
      expires_at: ago(-365 * 86_400),
      profiles,
    },
  }
}

function findIdentity(projectId: string, id: string) {
  return demoState.signingIdentities.find(
    (identity) => identity.project_id === projectId && identity.id === id,
  )
}

function nameTaken(projectId: string, name: string, except?: string) {
  return demoState.signingIdentities.some(
    (identity) =>
      identity.project_id === projectId &&
      identity.name === name &&
      identity.id !== except,
  )
}

export const signingHandlers = [
  demoApi.listSigningIdentities(async ({ params, request }) => {
    await demoDelay(150)
    const projectId = String(params.project_id)
    const denied = requireProjectRead(request, projectId)
    if (denied) return denied
    return HttpResponse.json({
      identities: demoState.signingIdentities
        .filter((identity) => identity.project_id === projectId)
        .sort(
          (a, b) =>
            a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
        )
        .map(withUses),
    })
  }),

  demoApi.createSigningIdentity(async ({ params, request }) => {
    await demoDelay(400)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const parsed = createSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError(parsed.error.issues[0].message, 'invalid_input')
    }
    const name = normalizeName(parsed.data.name)
    if (!name) {
      return demoError(
        "name must start with a letter or digit and use only letters, digits, '-' and '_' (max 64 chars)",
        'invalid_input',
      )
    }
    if (nameTaken(projectId, name)) {
      return demoError(
        `This project already has a signing identity named ${name}`,
        'name_taken',
        409,
      )
    }
    const summarized = summarize(
      parsed.data.kind,
      parsed.data.android,
      parsed.data.ios,
    )
    if ('error' in summarized) {
      return demoError(summarized.error, 'invalid_input')
    }
    const identity: SigningIdentity = {
      id: `sid-demo-${crypto.randomUUID().slice(0, 8)}`,
      project_id: projectId,
      name,
      kind: parsed.data.kind,
      ...summarized.summary,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.signingIdentities.push(identity)
    return HttpResponse.json({ identity: withUses(identity) }, { status: 201 })
  }),

  demoApi.updateSigningIdentity(async ({ params, request }) => {
    await demoDelay(350)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const identity = findIdentity(projectId, String(params.identity_id))
    if (!identity) return demoNotFound('Signing identity')
    const parsed = updateSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError(parsed.error.issues[0].message, 'invalid_input')
    }
    let name = identity.name
    if (parsed.data.name != null) {
      const normalized = normalizeName(parsed.data.name)
      if (!normalized) {
        return demoError(
          "name must start with a letter or digit and use only letters, digits, '-' and '_' (max 64 chars)",
          'invalid_input',
        )
      }
      if (nameTaken(projectId, normalized, identity.id)) {
        return demoError(
          `This project already has a signing identity named ${normalized}`,
          'name_taken',
          409,
        )
      }
      name = normalized
    }
    if (parsed.data.android || parsed.data.ios) {
      const summarized = summarize(
        identity.kind,
        parsed.data.android,
        parsed.data.ios,
      )
      if ('error' in summarized) {
        return demoError(summarized.error, 'invalid_input')
      }
      Object.assign(identity, {
        filename: undefined,
        key_alias: undefined,
        team_id: undefined,
        export_method: undefined,
        expires_at: undefined,
        profiles: undefined,
        ...summarized.summary,
      })
    }
    identity.name = name
    identity.updated_at = ago(0)
    return HttpResponse.json({ identity: withUses(identity) })
  }),

  demoApi.deleteSigningIdentity(async ({ params, request }) => {
    await demoDelay(300)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const identity = findIdentity(projectId, String(params.identity_id))
    if (!identity) return demoNotFound('Signing identity')
    const pipelineUses = withUses(identity).used_by_pipelines ?? []
    if (pipelineUses.length > 0) {
      const names = [...new Set(pipelineUses.map((use) => use.pipeline_name))]
      return demoError(
        `Pipelines sign with this identity: ${names.join(', ')}. Pick another in their signing settings first.`,
        'identity_in_use',
        409,
      )
    }
    const uses = withUses(identity).used_by ?? []
    if (uses.length > 0) {
      const list = uses
        .map((use) => `${use.pipeline_name} (${use.workflow})`)
        .join(', ')
      return demoError(
        `Workflow settings use this identity: ${list}. Pick another there first.`,
        'identity_in_use',
        409,
      )
    }
    demoState.signingIdentities = demoState.signingIdentities.filter(
      (candidate) => candidate.id !== identity.id,
    )
    return HttpResponse.json({ ok: true })
  }),
]
