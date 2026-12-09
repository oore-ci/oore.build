import { expect, test } from 'bun:test'
import {
  installDevice,
  installFor,
  installs,
  installsOn,
  newestPerApp,
} from './installs'

const NOW = 1_800_000_000
const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE_IN_APP =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0'
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36'

const apk = {
  artifact_type: 'apk',
  state: 'available',
  metadata: {},
  created_at: 10,
}
const adHoc = {
  artifact_type: 'ipa',
  state: 'available',
  created_at: 20,
  metadata: {
    ios_app: {
      bundle_identifier: 'build.oore.shop',
      display_name: 'Shop',
      version: '2.5.0',
      build_number: '41',
    },
    ios_signing: {
      effective_export_method: 'ad-hoc',
      bundle_ids: ['build.oore.shop'],
    },
  },
}
const forStore = {
  ...adHoc,
  metadata: {
    ...adHoc.metadata,
    ios_signing: {
      effective_export_method: 'app-store',
      bundle_ids: ['build.oore.shop'],
    },
  },
}

test('the device is told from the browser', () => {
  expect(installDevice(IPHONE_SAFARI)).toBe('iphone')
  expect(installDevice(IPHONE_IN_APP)).toBe('webview')
  expect(installDevice(ANDROID)).toBe('android')
  expect(installDevice('Mozilla/5.0 (Macintosh)')).toBe('other')
})

test('an iOS app installs only when signed for registered devices', () => {
  expect(installs(apk, NOW)).toBe(true)
  expect(installs(adHoc, NOW)).toBe(true)
  expect(installs(forStore, NOW)).toBe(false)
  expect(installs({ ...adHoc, metadata: {} }, NOW)).toBe(false)
  expect(installs({ ...apk, artifact_type: 'aab' }, NOW)).toBe(false)
})

test('a file that is gone or expired does not install', () => {
  expect(installs({ ...apk, state: 'deleted' }, NOW)).toBe(false)
  expect(installs({ ...apk, expires_at: NOW - 1 }, NOW)).toBe(false)
  expect(installs({ ...apk, expires_at: NOW + 60 }, NOW)).toBe(true)
})

test('each device gets its own kind of file, the newest one', () => {
  const newer = { ...apk, created_at: 30 }
  const files = [apk, adHoc, newer, forStore]
  expect(installFor(files, 'android', NOW)).toBe(newer)
  expect(installFor(files, 'iphone', NOW)).toBe(adHoc)
  expect(installFor(files, 'webview', NOW)).toBe(adHoc)
  expect(installFor(files, 'other', NOW)).toBeUndefined()
  expect(installFor([forStore], 'iphone', NOW)).toBeUndefined()
  expect(installsOn(files, NOW)).toBe('Android · iOS')
  expect(installsOn([forStore], NOW)).toBe('')
})

test('a tester sees each app’s newest good build first', () => {
  const build = (id, project_id, status, created_at) => ({
    id,
    project_id,
    status,
    created_at,
  })
  const { newest, earlier } = newestPerApp([
    build('a1', 'a', 'succeeded', 10),
    build('a2', 'a', 'failed', 40),
    build('a3', 'a', 'succeeded', 30),
    build('b1', 'b', 'succeeded', 50),
    build('b2', 'b', 'running', 60),
  ])
  expect(newest.map(({ id }) => id)).toEqual(['b1', 'a3'])
  expect(earlier.map(({ id }) => id)).toEqual(['a1'])
})
