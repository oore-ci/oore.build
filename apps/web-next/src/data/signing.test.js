import { describe, expect, test } from 'bun:test'
import { complete, identityLine, usedBy } from './signing'

const NOW = 1_800_000_000
const DAY = 86_400

describe('signing library', () => {
  test('a keystore names its alias', () => {
    expect(
      identityLine({ kind: 'android_keystore', key_alias: 'upload' }, NOW),
    ).toEqual({ text: 'Android keystore · alias upload', bad: false })
  })

  test('a certificate says what expires first', () => {
    const identity = {
      id: 'sid-1',
      kind: 'ios_distribution',
      name: 'Shop',
      project_id: 'p',
      expires_at: NOW + 200 * DAY,
      profiles: [
        { bundle_id: 'com.a', expires_at: NOW + 5 * DAY },
        { bundle_id: 'com.b', expires_at: NOW + 90 * DAY },
      ],
    }
    expect(identityLine(identity, NOW)).toEqual({
      text: 'iOS certificate · 2 profiles · a profile expires in 5 days',
      bad: true,
    })
    expect(
      identityLine({ ...identity, profiles: [], expires_at: NOW - DAY }, NOW),
    ).toEqual({ text: 'iOS certificate · certificate expired', bad: true })
    expect(
      identityLine({ ...identity, profiles: [], export_method: 'ad_hoc' }, NOW),
    ).toEqual({ text: 'iOS certificate · ad hoc', bad: false })
  })

  test('pipelines that use an identity are named once', () => {
    expect(
      usedBy({
        used_by_pipelines: [{ pipeline_id: '1', pipeline_name: 'Release' }],
        used_by: [
          { pipeline_id: '1', pipeline_name: 'Release', workflow: 'beta' },
          { pipeline_id: '2', pipeline_name: 'Nightly', workflow: 'all' },
        ],
      }),
    ).toEqual(['Release', 'Nightly'])
  })

  test('an upload is complete when its kind has what it needs', () => {
    const file = { name: 'a.p12' }
    const base = {
      kind: 'ios_distribution',
      name: 'Shop',
      file,
      password: '',
      profiles: [],
      keyAlias: '',
      keyPassword: '',
    }
    expect(complete(base)).toBe(false)
    expect(complete({ ...base, profiles: [file] })).toBe(true)
    expect(complete({ ...base, kind: 'android_keystore' })).toBe(false)
    expect(
      complete({ ...base, kind: 'android_keystore', keyAlias: 'upload' }),
    ).toBe(true)
  })
})
