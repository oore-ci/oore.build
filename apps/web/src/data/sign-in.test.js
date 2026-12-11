import { expect, test } from 'bun:test'
import { movedPath } from './moved.ts'
import {
  addressOf,
  callbackCheck,
  recoveryFrom,
  signInRefusal,
  signInWay,
  wayVerb,
} from './sign-in'

test('a local-only Oore signs in only on its own Mac', () => {
  const local = { runtime_mode: 'local', remote_auth_mode: 'oidc' }
  expect(signInWay(local, false, true)).toBe('local')
  expect(signInWay(local, false, false)).toBe('elsewhere')
  expect(signInWay(local, true, false)).toBe('elsewhere')
})

test('a recovery link wins over the method a remote Oore is set to', () => {
  const oidc = { runtime_mode: 'remote', remote_auth_mode: 'oidc' }
  const proxy = { runtime_mode: 'remote', remote_auth_mode: 'trusted_proxy' }
  expect(signInWay(oidc, false, false)).toBe('oidc')
  expect(signInWay(proxy, false, false)).toBe('trusted_proxy')
  expect(signInWay(proxy, true, false)).toBe('recovery')
  expect(wayVerb('recovery')).toBe('Recover access')
  expect(wayVerb('trusted_proxy')).toBe('Continue')
  expect(wayVerb('oidc')).toBe('Sign in')
})

test('only a well-formed recovery token is taken from the address', () => {
  const token = `oore_recovery_${'a1'.repeat(32)}`
  expect(recoveryFrom(`#recovery=${token}`)).toBe(token)
  expect(recoveryFrom('#recovery=oore_recovery_short')).toBeUndefined()
  expect(recoveryFrom('')).toBeUndefined()
})

test('a known refusal code gets a short sentence', () => {
  expect(
    signInRefusal({ code: 'local_recovery_capability_invalid', error: 'long' }),
  ).toBe('This recovery link no longer works. Run oore recovery again.')
  expect(signInRefusal({ code: 'other', error: 'The daemon said so' })).toBe(
    'The daemon said so',
  )
  expect(signInRefusal(new TypeError('Failed to fetch'))).toBe(
    'Could not sign in',
  )
})

test('a typed Oore address becomes an origin', () => {
  expect(addressOf('ci.example.com')).toBe('https://ci.example.com')
  expect(addressOf(' https://ci.example.com/login ')).toBe(
    'https://ci.example.com',
  )
  expect(addressOf('localhost:8787')).toBe('http://localhost:8787')
  expect(addressOf('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787')
  expect(addressOf('ftp://ci.example.com')).toBeUndefined()
  expect(addressOf('not an address')).toBeUndefined()
  expect(addressOf('')).toBeUndefined()
})

test('the callback is trusted only with the state kept before leaving', () => {
  const back = new URLSearchParams('code=c1&state=s1')
  expect(callbackCheck(back, 's1')).toEqual({ code: 'c1', state: 's1' })
  expect(callbackCheck(back, 'other')).toEqual({
    refused: 'This sign-in went stale. Start again.',
  })
  expect(callbackCheck(back, null)).toEqual({
    refused: 'This sign-in went stale. Start again.',
  })
  expect(
    callbackCheck(new URLSearchParams('error=access_denied'), 's1'),
  ).toEqual({ refused: 'The identity provider refused: access_denied' })
})

test('pages that moved keep their old addresses', () => {
  expect(movedPath('/projects')).toBe('/apps')
  expect(movedPath('/projects/p1')).toBe('/apps/p1')
  expect(movedPath('/projects/p1/pipelines/pl1')).toBe('/apps/p1/pipelines/pl1')
  expect(movedPath('/projects/p1/pipelines/new')).toBe('/apps/p1')
  expect(movedPath('/settings/integrations')).toBe('/settings/sources')
  expect(movedPath('/settings/integrations/i1')).toBe('/settings/sources/i1')
  expect(movedPath('/settings/store-credentials')).toBe('/settings/secrets')
  expect(movedPath('/settings/retention')).toBe('/settings/artifacts')
  expect(movedPath('/settings/preferences')).toBe('/settings/general')
  expect(movedPath('/settings')).toBe('/settings/general')
  expect(movedPath('/account/notifications')).toBe('/account')
  expect(movedPath('/builds/b1')).toBeUndefined()
  expect(movedPath('/projectsx')).toBeUndefined()
})
