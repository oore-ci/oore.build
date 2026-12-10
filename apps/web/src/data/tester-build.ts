// A build as a tester sees it: what it is called, which of its files this
// device can install and why not, and adding an iPhone to the team.
import type { Artifact, Build, DeviceRegistration } from '@oore/client/models'
import { installs, type Device } from './installs'

/** "FlutterShop 2.4.0 (118)": the app and the version people will test. */
export function releaseTitle(build: Build): string {
  const app = build.context?.project_name ?? 'Build'
  if (!build.version_name) return `${app} #${build.build_number}`
  return build.version_code
    ? `${app} ${build.version_name} (${build.version_code})`
    : `${app} ${build.version_name}`
}

type AppFile = Pick<
  Artifact,
  | 'artifact_type'
  | 'created_at'
  | 'expires_at'
  | 'file_size'
  | 'id'
  | 'metadata'
  | 'name'
  | 'state'
>

export interface AppRow<File> {
  file: File
  /** "Android app", "iOS debug app". */
  title: string
  /** What this device does with the file. */
  act: 'install' | 'download' | undefined
  /** Why this device does nothing with it. */
  why: string | undefined
}

function variant(name: string): string {
  const lower = name.toLowerCase()
  if (/\bdebug\b|[-_.]debug[-_.]/.test(lower)) return 'debug '
  return /\bprofile\b|[-_.]profile[-_.]/.test(lower) ? 'profile ' : ''
}

function standing(
  file: AppFile,
  device: Device,
  nowSeconds: number,
): Pick<AppRow<AppFile>, 'act' | 'why'> {
  const none = undefined
  if (file.state !== 'available') return { act: none, why: 'No longer kept' }
  if (file.expires_at != null && file.expires_at <= nowSeconds) {
    return { act: none, why: 'Expired' }
  }
  if (file.artifact_type === 'apk') {
    if (device === 'android') return { act: 'install', why: none }
    if (device === 'other') return { act: 'download', why: none }
    return { act: none, why: 'For Android phones' }
  }
  if (!installs(file, nowSeconds)) {
    return { act: none, why: 'Not signed for phones' }
  }
  if (device === 'android') return { act: none, why: 'For iPhones' }
  if (device === 'other') return { act: none, why: 'Open on an iPhone' }
  return { act: 'install', why: none }
}

/**
 * The apps a build made, the newest of each kind, the one this device
 * installs first.
 */
export function appRows<File extends AppFile>(
  files: ReadonlyArray<File>,
  device: Device,
  nowSeconds: number,
): Array<AppRow<File>> {
  const newest = [...files].sort((a, b) => b.created_at - a.created_at)
  return (['apk', 'ipa'] as const)
    .flatMap((kind) => {
      const file = newest.find((candidate) => candidate.artifact_type === kind)
      if (!file) return []
      const platform = kind === 'apk' ? 'Android' : 'iOS'
      return [
        {
          file,
          title: `${platform} ${variant(file.name)}app`,
          ...standing(file, device, nowSeconds),
        },
      ]
    })
    .sort((a, b) => Number(b.act === 'install') - Number(a.act === 'install'))
}

/** An iPhone browser inside another app may swallow the install prompt. */
export const EMBEDDED_BROWSER = 'If nothing happens, open this in Safari'

/** Whether this device could install an iOS app once it is on the team. */
export function mayRegister(
  rows: ReadonlyArray<Pick<AppRow<AppFile>, 'act' | 'file'>>,
  device: Device,
): boolean {
  return (
    (device === 'iphone' || device === 'webview') &&
    rows.some((row) => row.file.artifact_type === 'ipa')
  )
}

export interface Registering {
  /** What the row says under "This iPhone". */
  line: string
  /** Where the profile that reports the phone is downloaded. */
  profile: string | undefined
  waiting: boolean
  done: boolean
}

/** Where adding this iPhone to the team stands, in a line. */
export function registering(
  registration:
    | Pick<
        DeviceRegistration,
        'device_name' | 'error' | 'profile_url' | 'state'
      >
    | undefined,
): Registering {
  const rest = { profile: undefined, waiting: false, done: false }
  switch (registration?.state) {
    case 'registered':
      return {
        ...rest,
        done: true,
        line: `${registration.device_name ?? 'This iPhone'} is on the team. Builds made from now on install.`,
      }
    case 'pending':
      return {
        ...rest,
        waiting: true,
        profile: registration.profile_url ?? undefined,
        line: 'Install the profile in Settings, then come back',
      }
    case 'failed':
      return { ...rest, line: registration.error ?? 'Registering failed' }
    case 'expired':
      return { ...rest, line: 'That profile expired' }
    case undefined:
      return { ...rest, line: 'Not on the team yet' }
  }
}

const REGISTERING_POLL_MS = 3000

export function registeringPoll(
  registration: Pick<DeviceRegistration, 'state'> | null | undefined,
): number | false {
  return registration?.state === 'pending' ? REGISTERING_POLL_MS : false
}
