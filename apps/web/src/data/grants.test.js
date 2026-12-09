import { expect, test } from 'bun:test'
import {
  askedFor,
  deviceCode,
  grantBody,
  grantChoices,
  isDeviceCode,
  newGrant,
  outcome,
  safeReturn,
} from './grants'

const all = ['read', 'build', 'release_operate', 'release_manage', 'manage']

test('a new grant ticks reading and building, when they may be given', () => {
  expect(newGrant(all).abilities).toEqual(['read', 'build'])
  expect(newGrant(['read']).abilities).toEqual(['read'])
  expect(newGrant(all).expiry).toBe('90')
})

test('what an app asks for is ticked only when it is harmless', () => {
  expect(
    newGrant(all, ['read', 'release_operate', 'manage']).abilities,
  ).toEqual(['read', 'release_operate'])
  expect(newGrant(all, ['manage']).abilities).toEqual(['read'])
  expect(askedFor(['read', 'manage'])).toBe('Read, Manage settings')
})

test('only abilities the person may give are offered and sent', () => {
  const mine = ['read', 'build']
  expect(grantChoices(mine).map(({ id }) => id)).toEqual(['read', 'build'])
  const edit = {
    abilities: ['build', 'manage', 'read'],
    asks: ['read', 'build', 'manage'],
    apps: ['app-1'],
    expiry: '30',
  }
  expect(grantBody(edit, mine, 1000)).toEqual({
    abilities: ['read', 'build'],
    approval_abilities: ['build'],
    project_ids: ['app-1'],
    expires_at: 1000 + 30 * 86_400,
  })
})

test('a device code is eight letters with a dash', () => {
  expect(deviceCode('bcdf ghjk')).toBe('BCDF-GHJK')
  expect(deviceCode('bc1d')).toBe('BCD')
  expect(deviceCode('bcdfghjkxyz')).toBe('BCDF-GHJK')
  expect(isDeviceCode('BCDF-GHJK')).toBe(true)
  expect(isDeviceCode('BCDF-GH')).toBe(false)
})

test('a request has ended once it no longer waits', () => {
  expect(outcome('pending')).toBeUndefined()
  expect(outcome('approved')).toBe('given')
  expect(outcome('consumed')).toBe('given')
  expect(outcome('denied')).toBe('denied')
  expect(outcome('expired')).toBe('expired')
})

test('the browser returns only over HTTPS or to this computer', () => {
  expect(safeReturn('https://chat.example.com/cb?code=1')).toBe(true)
  expect(safeReturn('http://127.0.0.1:7777/cb')).toBe(true)
  expect(safeReturn('http://chat.example.com/cb')).toBe(false)
  expect(safeReturn('javascript:alert(1)')).toBe(false)
  expect(safeReturn('nonsense')).toBe(false)
})
