// Where build files are kept and when old ones are cleared: the two
// answers the Storage page edits as one form.
import type {
  ArtifactStorageProvider,
  ArtifactStorageSettings,
  RetentionCleanupSummary,
  RetentionCleanupTarget,
  RetentionPolicy,
  UpdateArtifactStorageSettingsRequest,
  UpdateRetentionPolicyRequest,
} from '@oore/client/models'
import { fileSize } from './files'
import { ago } from './time'

const MB = 1024 * 1024

export const PROVIDERS: Array<{ id: ArtifactStorageProvider; title: string }> =
  [
    { id: 'local', title: 'Folder on this machine' },
    { id: 's3', title: 'S3' },
    { id: 'r2', title: 'Cloudflare R2' },
    { id: 'disabled', title: 'Off' },
  ]

export const TARGETS: Array<{ id: RetentionCleanupTarget; title: string }> = [
  { id: 'artifacts_only', title: 'Files only, keep build history' },
  { id: 'full', title: 'Builds and their files' },
]

export const INTERVALS = [
  { id: '1800', title: '30 minutes' },
  { id: '3600', title: '1 hour' },
  { id: '21600', title: '6 hours' },
  { id: '86400', title: '24 hours' },
]

export const KEPT = [
  { id: 'succeeded', title: 'Succeeded' },
  { id: 'failed', title: 'Failed' },
  { id: 'canceled', title: 'Canceled' },
  { id: 'timed_out', title: 'Timed out' },
]

/** The form. A limit of 0 means there is none. */
export interface StorageEdit {
  provider: ArtifactStorageProvider
  folder: string
  bucket: string
  region: string
  endpoint: string
  /** Typed only to replace the stored keys. */
  accessKey: string
  secretKey: string
  cleans: boolean
  maxAgeDays: number
  maxBuilds: number
  maxSizeMb: number
  target: RetentionCleanupTarget
  every: string
  keeps: Array<string>
  reportOnly: boolean
}

export function storageEdit(
  settings: ArtifactStorageSettings,
  policy: RetentionPolicy,
): StorageEdit {
  return {
    provider: settings.provider,
    folder: settings.local_base_dir ?? '',
    bucket: settings.s3_bucket ?? '',
    region: settings.s3_region ?? '',
    endpoint: settings.s3_endpoint ?? '',
    accessKey: '',
    secretKey: '',
    cleans: policy.enabled,
    maxAgeDays: policy.max_age_days ?? 0,
    maxBuilds: policy.max_builds_per_project ?? 0,
    maxSizeMb: Math.round((policy.max_artifact_size_bytes ?? 0) / MB),
    target: policy.cleanup_target,
    every: String(policy.cleanup_interval_secs),
    keeps: [...policy.keep_statuses].sort(),
    reportOnly: policy.dry_run,
  }
}

const LOCATION = [
  'provider',
  'folder',
  'bucket',
  'region',
  'endpoint',
  'accessKey',
  'secretKey',
] as const satisfies ReadonlyArray<keyof StorageEdit>

const CLEANUP = [
  'cleans',
  'maxAgeDays',
  'maxBuilds',
  'maxSizeMb',
  'target',
  'every',
  'keeps',
  'reportOnly',
] as const satisfies ReadonlyArray<keyof StorageEdit>

function differs(
  before: StorageEdit,
  now: StorageEdit,
  keys: ReadonlyArray<keyof StorageEdit>,
): number {
  return keys.filter((key) => String(before[key]) !== String(now[key])).length
}

/** How many settings differ, in each of the two answers. */
export function unsaved(before: StorageEdit, now: StorageEdit) {
  return {
    location: differs(before, now, LOCATION),
    cleanup: differs(before, now, CLEANUP),
  }
}

export function usesBucket(provider: ArtifactStorageProvider): boolean {
  return provider === 's3' || provider === 'r2'
}

export function locationBody(
  edit: StorageEdit,
): UpdateArtifactStorageSettingsRequest {
  if (edit.provider === 'local') {
    return { provider: 'local', local_base_dir: edit.folder.trim() || null }
  }
  if (!usesBucket(edit.provider)) return { provider: edit.provider }
  return {
    provider: edit.provider,
    s3_bucket: edit.bucket.trim() || null,
    s3_region: edit.region.trim() || null,
    s3_endpoint: edit.endpoint.trim() || null,
    access_key_id: edit.accessKey.trim() || undefined,
    secret_access_key: edit.secretKey.trim() || undefined,
  }
}

export function cleanupBody(edit: StorageEdit): UpdateRetentionPolicyRequest {
  return {
    enabled: edit.cleans,
    max_age_days: edit.maxAgeDays || null,
    max_builds_per_project: edit.maxBuilds || null,
    max_artifact_size_bytes: edit.maxSizeMb ? edit.maxSizeMb * MB : null,
    cleanup_target: edit.target,
    cleanup_interval_secs: Number(edit.every),
    keep_statuses: edit.keeps,
    dry_run: edit.reportOnly,
  }
}

/** "Last run 1h ago · 3 builds, 1.00 GB freed". */
export function lastRun(
  summary: RetentionCleanupSummary | null | undefined,
  nowSeconds: number,
): string | undefined {
  if (!summary) return undefined
  const builds =
    summary.builds_expired === 1
      ? '1 build'
      : `${summary.builds_expired} builds`
  const freed = `${fileSize(summary.bytes_reclaimed)} ${summary.dry_run ? 'would be freed' : 'freed'}`
  return `Last run ${ago(nowSeconds - summary.ran_at)} · ${builds}, ${freed}`
}
