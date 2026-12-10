import { describe, expect, test } from 'bun:test'
import { editKey, inUse, keyError, keyLine, newKey } from './store-keys'

describe('store keys', () => {
  test('a new App Store Connect key needs every part', () => {
    const edit = newKey('app_store')
    expect(keyError(edit, 0)).toBe('Name the key')
    expect(keyError({ ...edit, name: 'Team' }, 0)).toBe('Add the key ID')
    const full = { ...edit, name: 'Team', keyId: 'K1', issuerId: 'I1' }
    expect(keyError(full, 0)).toBe('Pick the .p8 file')
    expect(keyError(full, 1)).toBe(undefined)
  })

  test('a stored key keeps its file', () => {
    const edit = editKey({
      id: 'k',
      name: 'Team',
      key_id: 'K1',
      issuer_id: 'I1',
      pipeline_count: 0,
    })
    expect(keyError(edit, 0)).toBe(undefined)
  })

  test('Google Play needs only the file', () => {
    expect(keyError(newKey('google_play'), 0)).toBe(
      'Pick the service account .json',
    )
    expect(keyError(newKey('google_play'), 1)).toBe(undefined)
  })

  test('who uses a key', () => {
    expect(keyLine({ key_id: 'K1', pipeline_count: 0 })).toBe('K1')
    expect(keyLine({ key_id: 'K1', pipeline_count: 2 })).toBe(
      'K1 · 2 pipelines',
    )
    expect(inUse({ pipeline_count: 0 })).toBe(undefined)
    expect(inUse({ pipeline_count: 1 })).toBe(
      'One pipeline signs with it. Switch it to another key first.',
    )
  })
})
