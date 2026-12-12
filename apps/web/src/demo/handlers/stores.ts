import * as z from 'zod'
import type {
  AppStoreConnectionTestResponse,
  GooglePlayCredentialsTestResponse,
  ProjectStoreOverride,
  ProjectStoresResponse,
} from '@oore/client/models'
import { PROJECT_IDS, ago } from '../seed'
import {
  demoState,
  type DemoAppStoreConnection,
  type DemoPlayConnection,
} from '../state'
import { demoApi } from './api'
import {
  demoError,
  json,
  nowEpoch,
  pipelineProjectId,
  projectOnly,
  projectRead,
  safeParseBody,
} from './helpers'
import { demoSharedKeySummary } from './store-credentials'

const PLAY_EMAIL = 'oore-publisher@oore-demo.iam.gserviceaccount.com'
const NOT_INVITED = 'build.oore.demo.payments'

export const demoAppPlaySecret = (pipelineId: string) => {
  const pid = pipelineProjectId(pipelineId)
  return pid
    ? demoState.playConnections.get(pid)?.service_account_secret
    : undefined
}

export const demoAppHasAppStoreKey = (pipelineId: string) => {
  const pid = pipelineProjectId(pipelineId)
  return !!pid && demoState.appStoreConnections.has(pid)
}

function storesResponse(projectId: string): ProjectStoresResponse {
  const play = demoState.playConnections.get(projectId)
  const appStore = demoState.appStoreConnections.get(projectId)
  const key = appStore ? demoSharedKeySummary(appStore.key_id) : undefined
  return {
    project_id: projectId,
    google_play: play
      ? { ...play, service_account_secret_present: true }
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
    .refine((v) => !v || PACKAGE.test(v)),
})
const appStoreSchema = z.object({
  app_store_connect_key_id: z.string().trim().min(1),
  bundle_id: z
    .string()
    .trim()
    .nullish()
    .refine((v) => !v || BUNDLE.test(v)),
})

const samePlay = (
  s: DemoPlayConnection | undefined,
  i: z.infer<typeof playSchema>,
) =>
  !!s &&
  s.service_account_secret === i.service_account_secret &&
  (s.package_name ?? null) === (i.package_name || null)

const sameAppStore = (
  s: DemoAppStoreConnection | undefined,
  keyId: string,
  bundleId: string | null,
) => !!s && s.key_id === keyId && (s.bundle_id ?? null) === bundleId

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
  demoApi.getProjectStores(
    projectRead(120, (_, id) => json(storesResponse(id))),
  ),

  demoApi.updateProjectGooglePlayConnection(
    projectOnly('pipelines:write', 200, async ({ request }, id) => {
      const parsed = await safeParseBody(
        request,
        playSchema,
        'invalid_input',
        'Check the secret name and package name',
      )
      if ('error' in parsed) return parsed.error
      const prev = demoState.playConnections.get(id)
      demoState.playConnections.set(id, {
        service_account_secret: parsed.data.service_account_secret,
        package_name: parsed.data.package_name || null,
        last_check: samePlay(prev, parsed.data) ? prev?.last_check : undefined,
        updated_at: ago(0),
      })
      return json(storesResponse(id))
    }),
  ),

  demoApi.deleteProjectGooglePlayConnection(
    projectOnly('pipelines:write', 200, (_, id) => {
      if (id === PROJECT_IDS.flutterShop) {
        return demoError(
          'Android Release uploads to Google Play with this connection. Turn its uploads off first.',
          'store_connection_in_use',
          409,
        )
      }
      demoState.playConnections.delete(id)
      return json(storesResponse(id))
    }),
  ),

  demoApi.testProjectGooglePlayConnection(
    projectOnly('pipelines:write', 700, async ({ request }, id) => {
      const parsed = await safeParseBody(
        request,
        playSchema,
        'invalid_input',
        'Check the secret name and package name',
      )
      if ('error' in parsed) return parsed.error
      const result = playTest(parsed.data)
      const saved = demoState.playConnections.get(id)
      if (samePlay(saved, parsed.data) && saved) saved.last_check = result
      return json(result)
    }),
  ),

  demoApi.updateProjectAppStoreConnection(
    projectOnly('pipelines:write', 200, async ({ request }, id) => {
      const parsed = await safeParseBody(
        request,
        appStoreSchema,
        'invalid_input',
        'Check the key and bundle ID',
      )
      if ('error' in parsed) return parsed.error
      const keyId = parsed.data.app_store_connect_key_id
      if (!demoSharedKeySummary(keyId)) {
        return demoError(
          'The selected App Store Connect key no longer exists',
          'invalid_api_key',
        )
      }
      const bundle = parsed.data.bundle_id || null
      const prev = demoState.appStoreConnections.get(id)
      demoState.appStoreConnections.set(id, {
        key_id: keyId,
        bundle_id: bundle,
        last_check: sameAppStore(prev, keyId, bundle)
          ? prev?.last_check
          : undefined,
        updated_at: ago(0),
      })
      return json(storesResponse(id))
    }),
  ),

  demoApi.deleteProjectAppStoreConnection(
    projectOnly('pipelines:write', 200, (_, id) => {
      demoState.appStoreConnections.delete(id)
      return json(storesResponse(id))
    }),
  ),

  demoApi.testProjectAppStoreConnection(
    projectOnly('pipelines:write', 700, async ({ request }, id) => {
      const parsed = await safeParseBody(
        request,
        appStoreSchema,
        'invalid_input',
        'Check the key and bundle ID',
      )
      if ('error' in parsed) return parsed.error
      const keyId = parsed.data.app_store_connect_key_id
      const key = demoSharedKeySummary(keyId)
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
      const saved = demoState.appStoreConnections.get(id)
      if (sameAppStore(saved, keyId, bundle) && saved) saved.last_check = result
      return json(result)
    }),
  ),
]
