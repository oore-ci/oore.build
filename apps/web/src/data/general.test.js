import { describe, expect, test } from 'bun:test'
import {
  aiBody,
  aiUse,
  blockers,
  generalEdit,
  networkBody,
  networkEdit,
  networkError,
  networkLine,
  oidcBody,
  preferencesBody,
  proxyBody,
  signInEdit,
  signInError,
  signInLine,
  unsaved,
} from './general'

const preferences = {
  mcp_enabled: true,
  direct_macos_runner_paused: false,
  key_storage_mode: 'keychain',
}
const ai = {
  enabled: true,
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  auto_explain: false,
  calls_today: 12,
  daily_limit: 200,
}

describe('general settings', () => {
  test('changes are counted by where they are saved', () => {
    const before = generalEdit(preferences, ai)
    expect(unsaved(before, before)).toEqual({ preferences: 0, ai: 0 })
    expect(
      unsaved(before, { ...before, mcp: false, key: 'sk-1', auto: true }),
    ).toEqual({ preferences: 1, ai: 2 })
  })

  test('what is sent for preferences and AI', () => {
    const now = { ...generalEdit(preferences, ai), paused: true, key: 'sk-1' }
    expect(preferencesBody(preferences, now)).toEqual({
      key_storage_mode: 'keychain',
      mcp_enabled: true,
      direct_macos_runner_paused: true,
    })
    expect(aiBody(now)).toEqual({
      enabled: true,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      api_key: 'sk-1',
      base_url: undefined,
      auto_explain: false,
    })
    expect(aiUse(ai)).toBe('12 of 200 today')
    expect(aiUse({ ...ai, calls_today: 0 })).toBe(undefined)
  })

  test('the network form', () => {
    const edit = networkEdit({
      public_url: 'https://ci.acme.dev',
      allowed_origins: ['https://ci.acme.dev', 'http://localhost:8787'],
    })
    expect(edit.origins).toBe('https://ci.acme.dev, http://localhost:8787')
    expect(networkBody({ ...edit, artifactUrl: ' ' })).toEqual({
      public_url: 'https://ci.acme.dev',
      artifact_delivery_url: undefined,
      allowed_origins: ['https://ci.acme.dev', 'http://localhost:8787'],
    })
    expect(networkError({ ...edit, origins: ' ' })).toBe(
      'Add at least one allowed origin',
    )
    expect(networkLine({ public_url: 'https://ci.acme.dev/' })).toBe(
      'ci.acme.dev',
    )
    expect(networkLine({})).toBe(undefined)
  })

  test('how people sign in', () => {
    const oidc = { issuer_url: 'https://accounts.acme.dev', client_id: 'oore' }
    const edit = signInEdit('oidc', oidc, undefined)
    expect(signInError(edit)).toBe(undefined)
    expect(oidcBody(edit)).toEqual({
      issuer_url: 'https://accounts.acme.dev',
      client_id: 'oore',
      client_secret: undefined,
    })
    expect(signInLine('oidc', oidc, undefined)).toBe('OIDC · accounts.acme.dev')
    const proxy = signInEdit('trusted_proxy', undefined, undefined)
    expect(signInError(proxy)).toBe('Add the proxy address range')
    expect(
      proxyBody({ ...proxy, proxies: '10.0.0.0/8, 192.168.1.4/32' }),
    ).toEqual({
      user_email_header: 'x-oore-user-email',
      trusted_proxy_cidrs: ['10.0.0.0/8', '192.168.1.4/32'],
      shared_secret: undefined,
    })
    expect(
      signInLine('trusted_proxy', undefined, { user_email_header: 'x-user' }),
    ).toBe('Trusted proxy · x-user')
  })

  test('only failing checks block', () => {
    expect(
      blockers({
        checks: [
          { id: 'a', ok: true },
          { id: 'b', ok: false },
        ],
      }).map((check) => check.id),
    ).toEqual(['b'])
    expect(blockers(undefined)).toEqual([])
  })
})
