// iOS signing Oore manages itself: it gets the certificate and the profiles
// from App Store Connect with an Apple key, for a team and its bundle IDs.
import type {
  IosExportMethod,
  PipelineIosSigningResponse,
  ProjectAppStoreConnection,
  UpdatePipelineIosSigningRequest,
} from '@oore/client/models'

export interface AppleSigning {
  teamId: string
  /** As typed: the app's bundle ID first, then its extensions, by commas. */
  bundleIds: string
  method: IosExportMethod
}

export const DISTRIBUTIONS: Array<{ id: IosExportMethod; title: string }> = [
  { id: 'app_store', title: 'App Store' },
  { id: 'ad_hoc', title: 'Ad hoc' },
]

/**
 * The stored Apple key signing would use: the one the pipeline already has,
 * else the one the app is connected to the App Store with. Empty keeps a
 * key the pipeline holds itself, and nothing means there is no key to use.
 */
export function appleKey(
  signing: PipelineIosSigningResponse,
  appStore: ProjectAppStoreConnection | null | undefined,
): string | undefined {
  if (signing.shared_api_key) return signing.shared_api_key.id
  if (signing.has_api_key) return ''
  return appStore?.key.id
}

/** Where an edit starts: what the pipeline has, else what the app says. */
export function appleSigningOf(
  signing: PipelineIosSigningResponse,
  appStore: ProjectAppStoreConnection | null | undefined,
): AppleSigning {
  const own = signing.bundle_ids.join(', ')
  return {
    teamId: signing.team_id ?? '',
    bundleIds: own || (appStore?.bundle_id ?? ''),
    method: signing.enabled ? signing.export_method : 'app_store',
  }
}

/** What to send, or nothing while the team or the bundle IDs are missing. */
export function appleSigningRequest(
  asked: AppleSigning,
  keyId: string | undefined,
): UpdatePipelineIosSigningRequest | undefined {
  const team_id = asked.teamId.trim()
  const bundle_ids = asked.bundleIds
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
  if (keyId === undefined || !team_id || bundle_ids.length === 0) {
    return undefined
  }
  const request: UpdatePipelineIosSigningRequest = {
    mode: 'api',
    enabled: true,
    export_method: asked.method,
    team_id,
    bundle_ids,
  }
  // An empty key is one the pipeline holds itself, which stays where it is.
  if (keyId) request.shared_api_key_id = keyId
  return request
}
