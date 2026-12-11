import { HttpResponse } from 'msw'
import * as z from 'zod'

import type {
  AppStoreConnectionTestResponse,
  GooglePlayCredentialsTestResponse,
  ProjectStoreOverride,
  ProjectStoresResponse,
} from '@oore/client/models'
import { requireDemoProjectPermission } from '../authorization'
import { PROJECT_IDS, ago } from '../seed'
import {
  demoState,
  type DemoAppStoreConnection,
  type DemoPlayConnection,
} from '../state'
import { demoApi } from './api'
import {
  demoDelay,
  demoError,
  nowEpoch,
  pipelineProjectId,
  requireProjectRead,
} from './helpers'
import { demoSharedKeySummary } from './store-credentials'

const PLAY_EMAIL = 'oore-publisher@oore-demo.iam.gserviceaccount.com'

// The shop app is connected to both stores; the others are not yet.
/** An app whose Play Console never invited the demo's service account. */
const NOT_INVITED = 'build.oore.demo.payments'

/** The Play secret the app's pipelines follow, when the app has one. */
export function demoAppPlaySecret(pipelineId: string) {
  const projectId = pipelineProjectId(pipelineId)
  return projectId
    ? demoState.playConnections.get(projectId)?.service_account_secret
    : undefined
}

/** Whether the pipeline's app has an App Store Connect key. */
export function demoAppHasAppStoreKey(pipelineId: string) {
  const projectId = pipelineProjectId(pipelineId)
  return !!projectId && demoState.appStoreConnections.has(projectId)
}

function storesResponse(projectId: string): ProjectStoresResponse {
  const play = demoState.playConnections.get(projectId)
  const appStore = demoState.appStoreConnections.get(projectId)
  const key = appStore ? demoSharedKeySummary(appStore.key_id) : undefined
  return {
    project_id: projectId,
    google_play: play
      ? {
          service_account_secret: play.service_account_secret,
          service_account_secret_present: true,
          package_name: play.package_name,
          last_check: play.last_check,
          updated_at: play.updated_at,
        }
      : null,
    app_store:
      appStore && key
        ? {
            key,
            bundle_id: appStore.bundle_id,
            last_check: appStore.last_check,
            updated_at: appStore.updated_at,
          }
        : null,
    overrides: [] satisfies Array<ProjectStoreOverride>,
  }
}

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/
const BUNDLE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/

const playSchema = z.object({
  service_account_secret: z.string().trim().min(1),
  package_name: z
    .string()
    .trim()
    .nullish()
    .refine((value) => !value || PACKAGE.test(value)),
})

const appStoreSchema = z.object({
  app_store_connect_key_id: z.string().trim().min(1),
  bundle_id: z
    .string()
    .trim()
    .nullish()
    .refine((value) => !value || BUNDLE.test(value)),
})

function samePlay(
  saved: DemoPlayConnection | undefined,
  input: z.infer<typeof playSchema>,
): boolean {
  return (
    !!saved &&
    saved.service_account_secret === input.service_account_secret &&
    (saved.package_name ?? null) === (input.package_name || null)
  )
}

function sameAppStore(
  saved: DemoAppStoreConnection | undefined,
  keyId: string,
  bundleId: string | null,
): boolean {
  return (
    !!saved && saved.key_id === keyId && (saved.bundle_id ?? null) === bundleId
  )
}

function playTest(
  body: z.infer<typeof playSchema>,
): GooglePlayCredentialsTestResponse {
  const base = {
    service_account_secret: body.service_account_secret,
    checked_at: nowEpoch(),
  }
  if (body.service_account_secret !== 'PLAY_SERVICE_ACCOUNT') {
    return {
      ...base,
      ok: false,
      message: `${body.service_account_secret} does not hold a Google service account JSON key. Store the whole key file downloaded from Google Cloud.`,
    }
  }
  if (!body.package_name) {
    return {
      ...base,
      ok: false,
      message:
        'Google accepted the key, but Oore does not know which app to check yet. Set the package name, then test again.',
      service_account_email: PLAY_EMAIL,
    }
  }
  if (body.package_name === NOT_INVITED) {
    return {
      ...base,
      ok: false,
      message: `${PLAY_EMAIL} is not invited for ${NOT_INVITED} in Play Console.`,
      package_name: NOT_INVITED,
      service_account_email: PLAY_EMAIL,
    }
  }
  return {
    ...base,
    ok: true,
    message: `${PLAY_EMAIL} can publish ${body.package_name} on Google Play.`,
    package_name: body.package_name,
    service_account_email: PLAY_EMAIL,
  }
}

export const storeHandlers = [
  demoApi.getProjectStores(async ({ params, request }) => {
    await demoDelay(120)
    const projectId = String(params.project_id)
    const forbidden = requireProjectRead(request, projectId)
    if (forbidden) return forbidden
    return HttpResponse.json(storesResponse(projectId))
  }),

  demoApi.updateProjectGooglePlayConnection(async ({ params, request }) => {
    await demoDelay(200)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const parsed = playSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError(
        'Check the secret name and package name',
        'invalid_input',
      )
    }
    const previous = demoState.playConnections.get(projectId)
    demoState.playConnections.set(projectId, {
      service_account_secret: parsed.data.service_account_secret,
      package_name: parsed.data.package_name || null,
      last_check: samePlay(previous, parsed.data)
        ? previous?.last_check
        : undefined,
      updated_at: ago(0),
    })
    return HttpResponse.json(storesResponse(projectId))
  }),

  demoApi.deleteProjectGooglePlayConnection(async ({ params, request }) => {
    await demoDelay(200)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    if (projectId === PROJECT_IDS.flutterShop) {
      return demoError(
        'Android Release uploads to Google Play with this connection. Turn its uploads off first.',
        'store_connection_in_use',
        409,
      )
    }
    demoState.playConnections.delete(projectId)
    return HttpResponse.json(storesResponse(projectId))
  }),

  demoApi.testProjectGooglePlayConnection(async ({ params, request }) => {
    await demoDelay(700)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const parsed = playSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError(
        'Check the secret name and package name',
        'invalid_input',
      )
    }
    const result = playTest(parsed.data)
    const saved = demoState.playConnections.get(projectId)
    if (samePlay(saved, parsed.data) && saved) saved.last_check = result
    return HttpResponse.json(result)
  }),

  demoApi.updateProjectAppStoreConnection(async ({ params, request }) => {
    await demoDelay(200)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const parsed = appStoreSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError('Check the key and bundle ID', 'invalid_input')
    }
    if (!demoSharedKeySummary(parsed.data.app_store_connect_key_id)) {
      return demoError(
        'The selected App Store Connect key no longer exists',
        'invalid_api_key',
      )
    }
    const bundle = parsed.data.bundle_id || null
    const previous = demoState.appStoreConnections.get(projectId)
    demoState.appStoreConnections.set(projectId, {
      key_id: parsed.data.app_store_connect_key_id,
      bundle_id: bundle,
      last_check: sameAppStore(
        previous,
        parsed.data.app_store_connect_key_id,
        bundle,
      )
        ? previous?.last_check
        : undefined,
      updated_at: ago(0),
    })
    return HttpResponse.json(storesResponse(projectId))
  }),

  demoApi.deleteProjectAppStoreConnection(async ({ params, request }) => {
    await demoDelay(200)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    demoState.appStoreConnections.delete(projectId)
    return HttpResponse.json(storesResponse(projectId))
  }),

  demoApi.testProjectAppStoreConnection(async ({ params, request }) => {
    await demoDelay(700)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'pipelines:write',
    )
    if (forbidden) return forbidden
    const parsed = appStoreSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError('Check the key and bundle ID', 'invalid_input')
    }
    const key = demoSharedKeySummary(parsed.data.app_store_connect_key_id)
    const bundle = parsed.data.bundle_id || null
    const result: AppStoreConnectionTestResponse = {
      ok: !!key && !!bundle,
      message: !key
        ? 'The selected App Store Connect key no longer exists.'
        : bundle
          ? `Key ${key.key_id} can reach ${bundle} in App Store Connect.`
          : 'Oore does not know which app to check yet. Set the bundle ID, then test again.',
      bundle_id: bundle,
      checked_at: nowEpoch(),
    }
    const saved = demoState.appStoreConnections.get(projectId)
    if (
      sameAppStore(saved, parsed.data.app_store_connect_key_id, bundle) &&
      saved
    ) {
      saved.last_check = result
    }
    return HttpResponse.json(result)
  }),
]
