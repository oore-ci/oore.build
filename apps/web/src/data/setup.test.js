import { expect, test } from 'bun:test'
import {
  accessOf,
  ownerLabel,
  providerAsk,
  providerOf,
  setupEnded,
  setupLink,
  setupRefusal,
  setupStep,
} from './setup'

const fresh = {
  is_configured: false,
  state: 'bootstrap_pending',
  runtime_mode: 'local',
  remote_auth_mode: 'oidc',
}
const remote = { ...fresh, runtime_mode: 'remote' }
const proxy = { ...remote, remote_auth_mode: 'trusted_proxy' }

test('who signs in follows the two settings the daemon keeps', () => {
  expect(accessOf(fresh)).toBe('local')
  expect(accessOf(remote)).toBe('oidc')
  expect(accessOf(proxy)).toBe('trusted_proxy')
})

test('setup starts with the token and ends once the Oore is set up', () => {
  expect(setupStep(fresh, false)).toBe('token')
  expect(setupStep(fresh, false, 'owner')).toBe('token')
  expect(setupStep({ ...fresh, is_configured: true }, true)).toBe('done')
  expect(setupStep({ ...remote, state: 'owner_created' }, true)).toBe('finish')
})

test('a local Oore goes from the choice straight to its owner', () => {
  expect(setupStep(fresh, true)).toBe('access')
  expect(setupStep(fresh, true, 'owner')).toBe('owner')
  expect(setupStep({ ...fresh, state: 'idp_configured' }, true)).toBe('owner')
})

test('a team Oore names its identity provider before its owner', () => {
  expect(setupStep(remote, true)).toBe('access')
  expect(setupStep(remote, true, 'provider')).toBe('provider')
  const saved = { ...remote, state: 'idp_configured' }
  expect(setupStep(saved, true)).toBe('owner')
  expect(setupStep(saved, true, 'provider')).toBe('provider')
  expect(setupStep(saved, true, 'access')).toBe('access')
})

test('an Oore behind a proxy waits for the terminal', () => {
  expect(setupStep(proxy, true)).toBe('proxy')
  expect(setupStep(proxy, true, 'access')).toBe('access')
  expect(setupStep({ ...proxy, state: 'idp_configured' }, true)).toBe('owner')
})

test('an issuer address names its provider', () => {
  expect(providerOf('https://accounts.google.com/')).toBe('google')
  expect(providerOf('https://acme.okta.com')).toBe('okta')
  expect(providerOf('https://acme.eu.auth0.com/')).toBe('auth0')
  expect(providerOf('https://sso.acme.dev/realms/ci')).toBe('keycloak')
  expect(providerOf('https://login.microsoftonline.com/abc/v2.0')).toBe(
    'microsoft',
  )
  expect(providerOf('https://id.acme.dev')).toBe('custom')
  expect(providerOf('nonsense')).toBe('custom')
})

test('the identity provider needs an address and a client', () => {
  const form = { issuer: '', clientId: '', secret: '', dropSecret: false }
  expect(providerAsk(form, undefined)).toEqual({
    refused: 'Enter the issuer address',
  })
  expect(
    providerAsk({ ...form, issuer: 'https://id.acme.dev' }, undefined),
  ).toEqual({ refused: 'Enter the client ID' })
  expect(
    providerAsk(
      { ...form, issuer: ' https://id.acme.dev ', clientId: ' web ' },
      undefined,
    ),
  ).toEqual({ body: { issuer_url: 'https://id.acme.dev', client_id: 'web' } })
})

test('a stored secret stays unless the client changes', () => {
  const saved = {
    issuer_url: 'https://id.acme.dev',
    client_id: 'web',
    has_client_secret: true,
  }
  const form = {
    issuer: 'https://id.acme.dev',
    clientId: 'web',
    secret: '',
    dropSecret: false,
  }
  expect(providerAsk(form, saved)).toEqual({
    body: { issuer_url: 'https://id.acme.dev', client_id: 'web' },
  })
  expect(providerAsk({ ...form, clientId: 'other' }, saved)).toEqual({
    refused: 'Enter the secret for this client',
  })
  expect(
    providerAsk({ ...form, clientId: 'other', dropSecret: true }, saved),
  ).toEqual({
    body: {
      issuer_url: 'https://id.acme.dev',
      client_id: 'other',
      clear_client_secret: true,
    },
  })
  expect(
    providerAsk({ ...form, secret: ' s3 ', dropSecret: true }, saved),
  ).toEqual({
    body: {
      issuer_url: 'https://id.acme.dev',
      client_id: 'web',
      client_secret: 's3',
    },
  })
})

test('a local owner is a label shaped like an email', () => {
  expect(ownerLabel(' Owner@Local ')).toBe('owner@local')
  expect(ownerLabel('owner')).toBeUndefined()
  expect(ownerLabel('a b@local')).toBeUndefined()
})

test('an ended session is told apart from other refusals', () => {
  const ended = { error: 'Session expired', code: 'session_expired' }
  expect(setupEnded(ended)).toBe(true)
  expect(setupEnded({ error: 'No', code: 'invalid_token' })).toBe(false)
  expect(setupRefusal(ended)).toBe('Setup session ended. Enter a new token.')
  expect(setupRefusal({ error: 'Discovery failed for issuer' })).toBe(
    'Discovery failed for issuer',
  )
  expect(setupRefusal(new TypeError('Failed to fetch'))).toBe(
    'Could not save that',
  )
})

const at = (address) => new URL(address)

test('the link from the terminal gives up its token and backend', () => {
  expect(
    setupLink(
      at(
        'http://127.0.0.1:8788/setup?backend=http%3A%2F%2F127.0.0.1%3A8788#bootstrap_token=abc',
      ),
      'http://127.0.0.1:8788',
      [],
    ),
  ).toEqual({ address: '/setup', token: 'abc' })
  expect(
    setupLink(at('https://ci.acme.dev/setup'), 'https://ci.acme.dev', []),
  ).toEqual({ address: '/setup' })
})

test('a link may switch to a saved Oore or to one on this machine', () => {
  expect(
    setupLink(
      at(
        'https://app.acme.dev/setup?backend=https://ci.acme.dev#bootstrap_token=abc',
      ),
      'https://other.acme.dev',
      ['https://ci.acme.dev/'],
    ),
  ).toEqual({ address: '/setup', token: 'abc', use: 'https://ci.acme.dev/' })
  expect(
    setupLink(
      at(
        'http://localhost:3000/setup?backend=http://127.0.0.1:8787&x=1#bootstrap_token=abc',
      ),
      'http://localhost:3000',
      [],
    ),
  ).toEqual({
    address: '/setup?x=1',
    token: 'abc',
    use: 'http://127.0.0.1:8787',
  })
})

test('a link to an unknown Oore is refused with its token', () => {
  expect(
    setupLink(
      at(
        'https://app.acme.dev/setup?backend=https://evil.example#bootstrap_token=abc',
      ),
      'https://ci.acme.dev',
      [],
    ),
  ).toEqual({ address: '/setup', refused: true })
  expect(
    setupLink(
      at(
        'https://app.acme.dev/setup?backend=javascript:alert(1)#bootstrap_token=abc',
      ),
      'https://ci.acme.dev',
      [],
    ),
  ).toEqual({ address: '/setup', refused: true })
})
