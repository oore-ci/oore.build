// The keys Oore signs in to the stores with, shared by every app.
import type { AppStoreConnectKeySummary } from '@oore/client/models'

/**
 * Google Play's service account is the instance secret of this name, so an
 * app or pipeline secret of the same name still wins over it.
 */
export const PLAY_SECRET = 'PLAY_SERVICE_ACCOUNT'

export const STORES = [
  { id: 'app_store', title: 'App Store Connect' },
  { id: 'google_play', title: 'Google Play' },
]

export interface KeyEdit {
  store: string
  /** The App Store Connect key being changed; absent for a new key. */
  id?: string
  name: string
  keyId: string
  issuerId: string
  /** The .p8 or the service account's .json. */
  files: Array<File>
}

export function newKey(store: string): KeyEdit {
  return { store, name: '', keyId: '', issuerId: '', files: [] }
}

export function editKey(key: AppStoreConnectKeySummary): KeyEdit {
  return {
    store: 'app_store',
    id: key.id,
    name: key.name,
    keyId: key.key_id,
    issuerId: key.issuer_id,
    files: [],
  }
}

/** What stops a key from being saved, or nothing. */
export function keyError(
  edit: Pick<KeyEdit, 'store' | 'id' | 'name' | 'keyId' | 'issuerId'>,
  picked: number,
): string | undefined {
  if (edit.store === 'google_play') {
    return picked === 0 ? 'Pick the service account .json' : undefined
  }
  if (edit.name.trim() === '') return 'Name the key'
  if (edit.keyId.trim() === '') return 'Add the key ID'
  if (edit.issuerId.trim() === '') return 'Add the issuer ID'
  // A stored key keeps its file unless a new one is picked.
  return picked === 0 && !edit.id ? 'Pick the .p8 file' : undefined
}

/** "T8K2L4M6NP · 2 pipelines". */
export function keyLine(
  key: Pick<AppStoreConnectKeySummary, 'key_id' | 'pipeline_count'>,
): string {
  const used = key.pipeline_count
  if (used === 0) return key.key_id
  return `${key.key_id} · ${used === 1 ? '1 pipeline' : `${used} pipelines`}`
}

/** A key in use cannot be deleted; this says who uses it. */
export function inUse(
  key: Pick<AppStoreConnectKeySummary, 'pipeline_count'>,
): string | undefined {
  const used = key.pipeline_count
  if (used === 0) return undefined
  return used === 1
    ? 'One pipeline signs with it. Switch it to another key first.'
    : `${used} pipelines sign with it. Switch them to another key first.`
}
