import { expect, test } from 'bun:test'
import {
  addressOf,
  recoveryFrom,
  safeRedirect,
  signInHref,
  signInRefusal,
  signInWay,
  wayVerb,
} from './sign-in'

const ORIGIN = 'https://ci.example.com'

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

test('sign-in leads back only to a page of this app', () => {
  expect(safeRedirect('/builds/42?tab=log', ORIGIN)).toBe('/builds/42?tab=log')
  expect(safeRedirect('https://evil.example/x', ORIGIN)).toBeUndefined()
  expect(safeRedirect('//evil.example/x', ORIGIN)).toBeUndefined()
  expect(safeRedirect('/\\evil.example', ORIGIN)).toBeUndefined()
  expect(safeRedirect('/login?redirect=/x', ORIGIN)).toBeUndefined()
  expect(safeRedirect('/setup/owner', ORIGIN)).toBeUndefined()
  expect(safeRedirect('/', ORIGIN)).toBeUndefined()
  expect(safeRedirect(undefined, ORIGIN)).toBeUndefined()
})

test('the sign-in link carries where to come back to', () => {
  expect(signInHref('/apps/a?tab=settings', ORIGIN)).toBe(
    '/login?redirect=%2Fapps%2Fa%3Ftab%3Dsettings',
  )
  expect(signInHref('/', ORIGIN)).toBe('/login')
  expect(signInHref('/login', ORIGIN)).toBe('/login')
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

test('the callback is trusted only with the state kept before leaving', async () => {
  const { callbackCheck } = await import('./sign-in')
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

test('the app opens on sign-in when signed out, and away from it when signed in', async () => {
  const { openingAddress } = await import('./sign-in')
  const at = (path) => new URL(path, ORIGIN)
  expect(openingAddress(at('/builds/7?tab=log'), false)).toBe(
    '/login?redirect=%2Fbuilds%2F7%3Ftab%3Dlog',
  )
  expect(openingAddress(at('/'), false)).toBe('/login')
  expect(openingAddress(at('/login'), false)).toBeUndefined()
  expect(openingAddress(at('/setup/owner'), false)).toBeUndefined()
  expect(openingAddress(at('/login?redirect=/apps'), true)).toBe('/apps')
  expect(openingAddress(at('/login'), true)).toBe('/')
  expect(openingAddress(at('/apps'), true)).toBeUndefined()
})

test('pages that moved keep their old addresses', async () => {
  const { movedPath } = await import('./opening.ts')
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
