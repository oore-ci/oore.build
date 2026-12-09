import { describe, expect, test } from 'bun:test'
import {
  cleanupBody,
  lastRun,
  locationBody,
  storageEdit,
  unsaved,
} from './storage'

const NOW = 1_800_000_000
const settings = { provider: 'local', local_base_dir: '/var/oore/artifacts' }
const policy = {
  enabled: true,
  max_age_days: 30,
  max_builds_per_project: null,
  max_artifact_size_bytes: 5120 * 1024 * 1024,
  cleanup_target: 'artifacts_only',
  cleanup_interval_secs: 86_400,
  keep_statuses: ['succeeded'],
  dry_run: false,
}

describe('the storage form', () => {
  test('reads both answers, and 0 stands for no limit', () => {
    const edit = storageEdit(settings, policy)
    expect(edit.folder).toBe('/var/oore/artifacts')
    expect(edit.maxBuilds).toBe(0)
    expect(edit.maxSizeMb).toBe(5120)
    expect(unsaved(edit, edit)).toEqual({ location: 0, cleanup: 0 })
    expect(cleanupBody(edit)).toEqual({
      enabled: true,
      max_age_days: 30,
      max_builds_per_project: null,
      max_artifact_size_bytes: 5120 * 1024 * 1024,
      cleanup_target: 'artifacts_only',
      cleanup_interval_secs: 86_400,
      keep_statuses: ['succeeded'],
      dry_run: false,
    })
  })

  test('counts what changed in each answer', () => {
    const before = storageEdit(settings, policy)
    const now = { ...before, folder: '/data', maxAgeDays: 14, keeps: [] }
    expect(unsaved(before, now)).toEqual({ location: 1, cleanup: 2 })
  })

  test('sends only what the provider needs', () => {
    const edit = storageEdit(settings, policy)
    expect(locationBody(edit)).toEqual({
      provider: 'local',
      local_base_dir: '/var/oore/artifacts',
    })
    expect(locationBody({ ...edit, provider: 'disabled' })).toEqual({
      provider: 'disabled',
    })
    expect(
      locationBody({
        ...edit,
        provider: 'r2',
        bucket: ' builds ',
        secretKey: 's',
      }),
    ).toEqual({
      provider: 'r2',
      s3_bucket: 'builds',
      s3_region: null,
      s3_endpoint: null,
      access_key_id: undefined,
      secret_access_key: 's',
    })
  })

  test('the last cleanup in a line', () => {
    expect(
      lastRun(
        {
          ran_at: NOW - 3600,
          builds_expired: 3,
          bytes_reclaimed: 1024 ** 3,
          dry_run: false,
        },
        NOW,
      ),
    ).toBe('Last run 1h ago · 3 builds, 1.00 GB freed')
    expect(lastRun(null, NOW)).toBeUndefined()
  })
})
