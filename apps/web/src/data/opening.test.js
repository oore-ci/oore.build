import assert from 'node:assert/strict'
import { test } from 'bun:test'

import {
  isLoopback,
  openingAddress,
  safeRedirect,
  signInHref,
  standsAlone,
} from './opening'

const ORIGIN = 'http://localhost:4173'

test('recognises loopback hosts and standalone auth routes', () => {
  for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) {
    assert.equal(isLoopback(host), true)
  }
  for (const host of ['127.0.0.2', 'ci.oore.build', '10.0.0.5', '']) {
    assert.equal(isLoopback(host), false)
  }

  for (const path of [
    '/login',
    '/login/callback',
    '/auth',
    '/auth/oidc',
    '/setup',
    '/setup/host',
  ]) {
    assert.equal(standsAlone(path), true)
  }
  for (const path of ['/', '/apps', '/builds', '/logins', '/settings']) {
    assert.equal(standsAlone(path), false)
  }
})

test('safeRedirect allows app routes with query/hash and blocks external or standalone targets', () => {
  assert.equal(
    safeRedirect('/apps/app-1?tab=builds#step-2', ORIGIN),
    '/apps/app-1?tab=builds#step-2',
  )
  assert.equal(safeRedirect('/builds', ORIGIN), '/builds')

  for (const rejected of [
    null,
    undefined,
    '',
    'apps',
    '/',
    'https://evil.com/apps',
    'http://localhost:4173/apps',
    '//evil.com/apps',
    '/\\evil.com',
    '/login',
    '/login?redirect=%2Fapps',
    '/auth/oidc',
    '/setup',
  ]) {
    assert.equal(safeRedirect(rejected, ORIGIN), undefined)
  }
})

test('signInHref and openingAddress route signed-out and signed-in navigation safely', () => {
  assert.equal(
    signInHref('/apps?q=1', ORIGIN),
    '/login?redirect=%2Fapps%3Fq%3D1',
  )
  assert.equal(signInHref('//evil.com', ORIGIN), '/login')
  assert.equal(signInHref('/', ORIGIN), '/login')

  assert.equal(
    openingAddress(
      new URL('http://localhost:4173/builds?page=2#bottom'),
      false,
    ),
    '/login?redirect=%2Fbuilds%3Fpage%3D2%23bottom',
  )
  assert.equal(
    openingAddress(new URL('http://localhost:4173/'), false),
    '/login',
  )
  assert.equal(
    openingAddress(new URL('http://localhost:4173/setup'), false),
    undefined,
  )
  assert.equal(
    openingAddress(new URL('http://localhost:4173/login'), false),
    undefined,
  )

  assert.equal(
    openingAddress(
      new URL('http://localhost:4173/login?redirect=%2Fapps%3Ftab%3Dsettings'),
      true,
    ),
    '/apps?tab=settings',
  )
  assert.equal(
    openingAddress(
      new URL('http://localhost:4173/login?redirect=%2F%2Fevil.com'),
      true,
    ),
    '/',
  )
  assert.equal(
    openingAddress(new URL('http://localhost:4173/login'), true),
    '/',
  )
  assert.equal(
    openingAddress(new URL('http://localhost:4173/apps'), true),
    undefined,
  )
})
