// Putting a build on a phone. Which files install, on which device, and
// what a tester sees first.
import type { Artifact, Build } from '@oore/client/models'
import * as v from 'valibot'

/**
 * `webview`: an iPhone browser inside another app, which may swallow the
 * install link. Installing is still offered there.
 */
export type Device = 'iphone' | 'webview' | 'android' | 'other'

export function installDevice(userAgent: string): Device {
  if (/iPhone|iPod/i.test(userAgent)) {
    // Real browsers carry a Safari token; a bare embedded one drops it.
    const embedded =
      !/Safari\//i.test(userAgent) ||
      /\b(?:FBAN|FBAV|FB_IAB|Instagram|GSA|Line|MicroMessenger|Snapchat)\b/i.test(
        userAgent,
      )
    return embedded ? 'webview' : 'iphone'
  }
  return /Android/i.test(userAgent) ? 'android' : 'other'
}

const filled = v.pipe(v.string(), v.trim(), v.minLength(1))

// What the runner records about an iOS app that phones can install.
const iosInstall = v.object({
  ios_app: v.object({
    bundle_identifier: filled,
    display_name: filled,
    version: filled,
    build_number: filled,
  }),
  ios_signing: v.object({
    effective_export_method: v.picklist(['ad-hoc', 'release-testing']),
    bundle_ids: v.array(v.string()),
  }),
})

type Installable = Pick<
  Artifact,
  'artifact_type' | 'expires_at' | 'metadata' | 'state'
>

/**
 * Whether phones can install this file now. An Android app always can; an
 * iOS app only when it was signed for registered devices.
 */
export function installs(file: Installable, nowSeconds: number): boolean {
  if (file.state !== 'available') return false
  if (file.expires_at != null && file.expires_at <= nowSeconds) return false
  if (file.artifact_type === 'apk') return true
  if (file.artifact_type !== 'ipa') return false
  const signed = v.safeParse(iosInstall, file.metadata)
  return (
    signed.success &&
    signed.output.ios_signing.bundle_ids.includes(
      signed.output.ios_app.bundle_identifier,
    )
  )
}

/** The file this device installs, the newest when a build has several. */
export function installFor<
  File extends Installable & Pick<Artifact, 'created_at'>,
>(
  files: ReadonlyArray<File>,
  device: Device,
  nowSeconds: number,
): File | undefined {
  if (device === 'other') return undefined
  const kind = device === 'android' ? 'apk' : 'ipa'
  return files
    .filter((file) => file.artifact_type === kind && installs(file, nowSeconds))
    .sort((a, b) => b.created_at - a.created_at)[0]
}

/** "Android · iOS": the phones a build's files install on. */
export function installsOn(
  files: ReadonlyArray<Installable>,
  nowSeconds: number,
): string {
  const ready = files.filter((file) => installs(file, nowSeconds))
  return [
    ready.some((file) => file.artifact_type === 'apk') ? 'Android' : undefined,
    ready.some((file) => file.artifact_type === 'ipa') ? 'iOS' : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * What a tester opens first: each app's newest build that finished well,
 * the app built last first. The rest are the earlier builds.
 */
export function newestPerApp(builds: ReadonlyArray<Build>) {
  const done = builds
    .filter((build) => build.status === 'succeeded')
    .sort((a, b) => b.created_at - a.created_at)
  const seen = new Set<string>()
  const newest: Array<Build> = []
  const earlier: Array<Build> = []
  for (const build of done) {
    if (seen.has(build.project_id)) earlier.push(build)
    else {
      seen.add(build.project_id)
      newest.push(build)
    }
  }
  return { newest, earlier }
}
