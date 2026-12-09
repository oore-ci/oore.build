// A pipeline's setup, a line each: how it signs, where it publishes. A part
// that is switched off has no line.
import type {
  PipelineAndroidSigningResponse,
  PipelineAppStorePublishResponse,
  PipelineGooglePlayPublishResponse,
  PipelineIosSigningResponse,
  PipelineWorkflowSummary,
} from '@oore/client/models'
import { expiryBand } from './signing-expiry'

const DAY = 86_400

export interface SetupLine {
  text: string
  /** It stops builds or will soon, so the row is drawn as broken. */
  bad?: boolean
}

function days(count: number): string {
  return count === 1 ? '1 day' : `${count} days`
}

export function iosSigningLine(
  signing: PipelineIosSigningResponse,
  nowSeconds: number,
): SetupLine | undefined {
  if (!signing.enabled) return undefined
  const who =
    signing.identity_name ??
    (signing.mode === 'api' ? 'Managed with the Apple key' : 'Certificate')
  const how = signing.export_method === 'app_store' ? 'App Store' : 'Ad hoc'
  const ends = signing.p12_expires_at
  const band = ends ? expiryBand(ends, nowSeconds) : null
  if (!ends || !band) return { text: `${who} · ${how}` }
  const left = Math.ceil((ends - nowSeconds) / DAY)
  return {
    text:
      band === 'expired'
        ? `${who} · ${how} · certificate expired`
        : `${who} · ${how} · certificate expires in ${days(left)}`,
    bad: band !== 'month',
  }
}

export function androidSigningLine(
  signing: PipelineAndroidSigningResponse,
): SetupLine | undefined {
  const release = signing.release
  if (!release.enabled) return undefined
  // A keystore from the app's signing library is kept with the identity.
  if (!release.has_keystore && !release.identity_id) {
    return { text: 'No keystore', bad: true }
  }
  const who = release.identity_name ?? release.keystore_filename ?? 'Keystore'
  return {
    text: release.key_alias ? `${who} · alias ${release.key_alias}` : who,
  }
}

export function appStoreLine(
  publish: PipelineAppStorePublishResponse,
): SetupLine | undefined {
  const config = publish.config
  if (!config.enabled) return undefined
  if (!publish.has_api_key) return { text: 'No App Store key', bad: true }
  if (config.destination === 'app_store') {
    return {
      text: config.submit_for_review
        ? 'App Store · sent for review'
        : 'App Store · not sent for review',
    }
  }
  const groups = config.testflight_groups
  return {
    text:
      groups.length > 0 ? `TestFlight · ${groups.join(', ')}` : 'TestFlight',
  }
}

export function playLine(
  publish: PipelineGooglePlayPublishResponse,
): SetupLine | undefined {
  const config = publish.config
  if (!config || config.enabled === false) return undefined
  if (!publish.service_account_secret_present) {
    return { text: 'No Google Play key', bad: true }
  }
  const parts = [`${config.track} track`]
  if (config.draft) parts.push('as a draft')
  else if (config.rollout_percent && config.rollout_percent < 100) {
    parts.push(`${config.rollout_percent}% of users`)
  }
  return { text: parts.join(' · ') }
}

const PLATFORM = new Map([
  ['android', 'Android'],
  ['ios', 'iOS'],
  ['macos', 'macOS'],
  ['web', 'Web'],
  ['linux', 'Linux'],
  ['windows', 'Windows'],
])

/** What a workflow builds and where it sends it. */
export function workflowLine(workflow: PipelineWorkflowSummary): SetupLine {
  const wrong = workflow.errors?.[0]
  if (wrong) return { text: wrong, bad: true }
  const builds = workflow.platforms.map(
    (platform) => PLATFORM.get(platform) ?? platform,
  )
  // The daemon writes "ios publishes to the TestFlight group Internal
  // (workflows.release…)"; the row keeps where it goes.
  const sends = workflow.publishes.map((line) =>
    line.replace(/\s*\([^)]*\)$/, '').replace(/^\w+ publishes to (the )?/, ''),
  )
  return {
    text: [builds.join(', '), sends.join(', ')].filter(Boolean).join(' · '),
  }
}
