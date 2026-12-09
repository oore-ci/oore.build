import { describe, expect, test } from 'bun:test'
import {
  newToken,
  sortedTokens,
  tokenBody,
  tokenLine,
  tokenRoles,
  tokenStanding,
} from './tokens'

const NOW = 1_800_000_000
const token = (over) => ({
  name: 'CI',
  prefix: 'oore_3fa9',
  role: 'developer',
  abilities: ['read', 'build'],
  approval_abilities: [],
  is_expired: false,
  is_revoked: false,
  created_at: NOW - 1000,
  ...over,
})

describe('API tokens in words', () => {
  test('a token never outranks its maker or its account', () => {
    expect(tokenRoles('admin').map((role) => role.id)).toEqual([
      'admin',
      'developer',
      'qa_viewer',
    ])
    expect(tokenRoles('owner', 'developer').map((role) => role.id)).toEqual([
      'developer',
      'qa_viewer',
    ])
    expect(tokenRoles(undefined).map((role) => role.id)).toEqual(['qa_viewer'])
  })

  test('what a new token asks the daemon for', () => {
    const edit = {
      ...newToken('developer'),
      name: ' CI ',
      asks: ['build', 'manage'],
      apps: ['p1'],
    }
    expect(tokenBody(edit, NOW)).toEqual({
      name: 'CI',
      role: 'developer',
      expires_at: NOW + 90 * 86_400,
      abilities: ['read', 'build'],
      approval_abilities: ['build'],
      project_ids: ['p1'],
      service_account_id: undefined,
    })
    expect(tokenBody({ ...edit, expiry: 'never' }, NOW).expires_at).toBe(
      undefined,
    )
  })

  test('a line and a standing for the list', () => {
    expect(
      tokenLine(
        token({
          created_by_email: 'deploy-bot',
          approval_abilities: ['build'],
          project_ids: ['p1'],
        }),
      ),
    ).toBe('deploy-bot · Developer · Read, Build · asks first · 1 app')
    expect(tokenStanding(token({ is_revoked: true }), NOW)).toBe('Revoked')
    expect(tokenStanding(token({ is_expired: true }), NOW)).toBe('Expired')
    expect(
      tokenStanding(
        token({ last_used_at: NOW - 7200, expires_at: NOW + 12 * 86_400 }),
        NOW,
      ),
    ).toBe('Used 2h ago · expires in 12d')
    expect(tokenStanding(token({}), NOW)).toBe('Never used')
  })

  test('tokens that work come first', () => {
    expect(
      sortedTokens([
        token({ id: 'dead', is_revoked: true, created_at: NOW }),
        token({ id: 'old', created_at: NOW - 50 }),
        token({ id: 'new', created_at: NOW - 10 }),
      ]).map((one) => one.id),
    ).toEqual(['new', 'old', 'dead'])
  })
})
