import assert from 'node:assert/strict'
import { test } from 'bun:test'
import {
  appRows,
  mayRegister,
  registering,
  registeringPoll,
  releaseTitle,
} from './tester-build.ts'

const NOW = 10_000
const signed = {
  ios_app: {
    bundle_identifier: 'build.oore.shop',
    display_name: 'Shop',
    version: '2.4.0',
    build_number: '118',
  },
  ios_signing: {
    effective_export_method: 'ad-hoc',
    bundle_ids: ['build.oore.shop'],
  },
}
const file = (over = {}) => ({
  id: 'f1',
  name: 'app-release.apk',
  artifact_type: 'apk',
  state: 'available',
  created_at: 100,
  ...over,
})
const ipa = (over = {}) =>
  file({
    id: 'f2',
    name: 'Shop.ipa',
    artifact_type: 'ipa',
    metadata: signed,
    ...over,
  })

test('a build is called by its app and version', () => {
  const context = { project_name: 'FlutterShop' }
  assert.equal(
    releaseTitle({ context, version_name: '2.4.0', version_code: 118 }),
    'FlutterShop 2.4.0 (118)',
  )
  assert.equal(
    releaseTitle({ context, version_name: '2.4.0' }),
    'FlutterShop 2.4.0',
  )
  assert.equal(releaseTitle({ context, build_number: 7 }), 'FlutterShop #7')
  assert.equal(releaseTitle({ build_number: 7 }), 'Build #7')
})

test('each phone installs its own app, and a computer downloads Android', () => {
  const files = [file(), ipa()]
  const onAndroid = appRows(files, 'android', NOW)
  assert.deepEqual(
    onAndroid.map((row) => [row.title, row.act, row.why]),
    [
      ['Android app', 'install', undefined],
      ['iOS app', undefined, 'For iPhones'],
    ],
  )
  const onIphone = appRows(files, 'iphone', NOW)
  assert.deepEqual(
    onIphone.map((row) => [row.title, row.act, row.why]),
    [
      ['iOS app', 'install', undefined],
      ['Android app', undefined, 'For Android phones'],
    ],
  )
  const onDesk = appRows(files, 'other', NOW)
  assert.deepEqual(
    onDesk.map((row) => [row.title, row.act, row.why]),
    [
      ['Android app', 'download', undefined],
      ['iOS app', undefined, 'Open on an iPhone'],
    ],
  )
})

test('a file that cannot install says why', () => {
  const why = (one) => appRows([one], 'iphone', NOW)[0].why
  assert.equal(why(ipa({ state: 'deleted' })), 'No longer kept')
  assert.equal(why(ipa({ expires_at: NOW - 1 })), 'Expired')
  assert.equal(why(ipa({ metadata: {} })), 'Not signed for phones')
})

test('only the newest app of a kind shows, named by its variant', () => {
  const rows = appRows(
    [
      file({ id: 'old', created_at: 1 }),
      file({ id: 'new', name: 'app-debug.apk', created_at: 2 }),
      file({ id: 'bundle', artifact_type: 'aab' }),
    ],
    'android',
    NOW,
  )
  assert.deepEqual(
    rows.map((row) => [row.file.id, row.title]),
    [['new', 'Android debug app']],
  )
})

test('an iPhone may join the team when the build has an iOS app', () => {
  assert.equal(mayRegister(appRows([ipa()], 'iphone', NOW), 'iphone'), true)
  assert.equal(mayRegister(appRows([ipa()], 'webview', NOW), 'webview'), true)
  assert.equal(mayRegister(appRows([file()], 'iphone', NOW), 'iphone'), false)
  assert.equal(mayRegister(appRows([ipa()], 'other', NOW), 'other'), false)
})

test('registering says where it stands', () => {
  assert.equal(registering(undefined).line, 'Not on the team yet')
  const pending = registering({ state: 'pending', profile_url: '/p' })
  assert.equal(pending.waiting, true)
  assert.equal(pending.profile, '/p')
  const done = registering({
    state: 'registered',
    device_name: 'Taylor’s iPhone',
  })
  assert.equal(done.done, true)
  assert.match(done.line, /^Taylor’s iPhone is on the team/)
  assert.equal(
    registering({ state: 'failed', error: 'Apple refused' }).line,
    'Apple refused',
  )
  assert.equal(registering({ state: 'expired' }).line, 'That profile expired')
  assert.equal(registeringPoll({ state: 'pending' }), 3000)
  assert.equal(registeringPoll({ state: 'registered' }), false)
  assert.equal(registeringPoll(null), false)
})
