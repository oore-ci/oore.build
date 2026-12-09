import assert from 'node:assert/strict'
import { test } from 'bun:test'
import {
  appleKey,
  appleSigningOf,
  appleSigningRequest,
} from './apple-signing.ts'

const signing = (over) => ({
  enabled: false,
  mode: 'manual',
  export_method: 'ad_hoc',
  bundle_ids: [],
  has_api_key: false,
  provisioning_profiles: [],
  ...over,
})
const appStore = { key: { id: 'key-app' }, bundle_id: 'com.acme.shop' }

test('signing uses the pipeline’s Apple key, else the app’s', () => {
  assert.equal(
    appleKey(signing({ shared_api_key: { id: 'key-own' } }), appStore),
    'key-own',
  )
  assert.equal(appleKey(signing({ has_api_key: true }), appStore), '')
  assert.equal(appleKey(signing({}), appStore), 'key-app')
  assert.equal(appleKey(signing({}), null), undefined)
})

test('an edit starts from the pipeline, else from the app’s bundle ID', () => {
  assert.deepEqual(appleSigningOf(signing({}), appStore), {
    teamId: '',
    bundleIds: 'com.acme.shop',
    method: 'app_store',
  })
  assert.deepEqual(
    appleSigningOf(
      signing({
        enabled: true,
        mode: 'api',
        team_id: 'ABCDE12345',
        bundle_ids: ['com.acme.shop', 'com.acme.shop.share'],
      }),
      appStore,
    ),
    {
      teamId: 'ABCDE12345',
      bundleIds: 'com.acme.shop, com.acme.shop.share',
      method: 'ad_hoc',
    },
  )
})

test('the request names the team, the bundle IDs and the key', () => {
  const asked = {
    teamId: ' ABCDE12345 ',
    bundleIds: 'com.acme.shop, com.acme.shop.share,',
    method: 'app_store',
  }
  assert.deepEqual(appleSigningRequest(asked, 'key-app'), {
    mode: 'api',
    enabled: true,
    export_method: 'app_store',
    team_id: 'ABCDE12345',
    bundle_ids: ['com.acme.shop', 'com.acme.shop.share'],
    shared_api_key_id: 'key-app',
  })
  // A key the pipeline holds itself is left where it is.
  assert.equal('shared_api_key_id' in appleSigningRequest(asked, ''), false)
})

test('nothing is sent without a key, a team or a bundle ID', () => {
  const asked = { teamId: 'T', bundleIds: 'a.b', method: 'app_store' }
  assert.equal(appleSigningRequest(asked, undefined), undefined)
  assert.equal(appleSigningRequest({ ...asked, teamId: ' ' }, 'k'), undefined)
  assert.equal(
    appleSigningRequest({ ...asked, bundleIds: ',' }, 'k'),
    undefined,
  )
})
