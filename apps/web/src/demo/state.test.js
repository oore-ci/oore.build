import assert from 'node:assert/strict'
import { afterEach, test } from 'bun:test'

import { createDemoState, demoState, resetDemoState } from './state'
import { auditLogHandlers } from './handlers/audit-logs'
import { notificationHandlers } from './handlers/notifications'
import { settingsHandlers } from './handlers/settings'
import { setupHandlers } from './handlers/setup'

afterEach(() => {
  resetDemoState()
})

function findHandler(handlers, header) {
  const handler = handlers.find((candidate) => candidate.info.header === header)
  assert.ok(handler, `expected handler for ${header}`)
  return handler
}

async function runJsonHandler(handlers, header, url, init) {
  const handler = findHandler(handlers, header)
  const result = await handler.run({ request: new Request(url, init) })
  assert.ok(result?.response, `expected Response from ${header}`)
  return {
    status: result.response.status,
    body: await result.response.json(),
  }
}

test('createDemoState handles empty and setup scenarios without full fixture seeding', () => {
  const emptyState = createDemoState('empty')
  assert.deepEqual(emptyState.projects, [])
  assert.deepEqual(emptyState.pipelines, [])
  assert.deepEqual(emptyState.builds, [])
  assert.equal(emptyState.preferences.runtime_mode, 'local')
  assert.equal(emptyState.setupStatus.state, 'ready')
  assert.equal(emptyState.setupStatus.is_configured, true)
  assert.equal(emptyState.runners.length, 1)

  const setupState = createDemoState('setup')
  assert.deepEqual(setupState.projects, [])
  assert.deepEqual(setupState.pipelines, [])
  assert.deepEqual(setupState.builds, [])
  assert.deepEqual(setupState.runners, [])
  assert.equal(setupState.preferences.runtime_mode, 'local')
  assert.equal(setupState.setupStatus.state, 'bootstrap_pending')
  assert.equal(setupState.setupStatus.setup_mode, true)
  assert.equal(setupState.setupOwnerEmail, null)
})

test('resetDemoState isolates mutations across state stores', () => {
  const initialSecretCount = demoState.secrets.length
  assert.ok(initialSecretCount > 0)

  demoState.testerGroups.set('grp-custom', {
    id: 'grp-custom',
    name: 'Custom group',
    email_count: 1,
    emails: ['qa@example.com'],
    created_at: 1,
    updated_at: 1,
  })
  demoState.appStoreConfigs.set('pip-custom', {
    config: {
      enabled: true,
      destination: 'testflight',
      testflight_groups: [],
      release_notes: [],
      uses_non_exempt_encryption: false,
      submit_for_review: false,
      phased_release: false,
    },
    updated_at: 1,
  })
  demoState.secrets.length = 0
  demoState.releaseFreezes.set('prj-custom', {
    active: true,
    enabled_at: 1,
  })
  demoState.appStoreConnectKeys.push({
    id: 'asc-key-extra',
    name: 'Extra',
    key_id: 'EXTRA12345',
    issuer_id: 'issuer-extra',
    created_at: 1,
    updated_at: 1,
  })
  demoState.notificationPreferences.set('usr-1', [])

  resetDemoState()

  assert.equal(demoState.testerGroups.has('grp-custom'), false)
  assert.equal(demoState.appStoreConfigs.has('pip-custom'), false)
  assert.equal(demoState.secrets.length, initialSecretCount)
  assert.equal(demoState.releaseFreezes.size, 0)
  assert.equal(demoState.appStoreConnectKeys.length, 1)
  assert.equal(demoState.notificationPreferences.size, 0)
})

test('fixed settings, notifications, audit-logs, and setup handlers return valid contracts', async () => {
  // 1. Settings OIDC 404 shape + clientId update persistence
  demoState.oidc.configured = false
  const oidcMissing = await runJsonHandler(
    settingsHandlers,
    'GET */v1/settings/external-access/oidc',
    'http://localhost/v1/settings/external-access/oidc',
  )
  assert.equal(oidcMissing.status, 404)
  assert.equal(oidcMissing.body.code, 'oidc_not_configured')
  assert.ok(oidcMissing.body.error.includes('OIDC'))

  const owner = demoState.personas.find((persona) => persona.role === 'owner')
  assert.ok(owner)
  const oidcSaved = await runJsonHandler(
    settingsHandlers,
    'PUT */v1/settings/external-access/oidc',
    'http://localhost/v1/settings/external-access/oidc',
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({
        issuer_url: 'https://accounts.example.com',
        client_id: 'updated-client-id',
      }),
    },
  )
  assert.equal(oidcSaved.status, 200)
  const oidcRead = await runJsonHandler(
    settingsHandlers,
    'GET */v1/settings/external-access/oidc',
    'http://localhost/v1/settings/external-access/oidc',
  )
  assert.equal(oidcRead.status, 200)
  assert.equal(oidcRead.body.client_id, 'updated-client-id')

  // 2. Notifications 404 { error, code } shape
  const channelMissing = await runJsonHandler(
    notificationHandlers,
    'GET */v1/settings/notification-channels/:id',
    'http://localhost/v1/settings/notification-channels/nonexistent',
  )
  assert.equal(channelMissing.status, 404)
  assert.deepEqual(channelMissing.body, {
    error: 'Channel not found',
    code: 'not_found',
  })

  // 3. Audit logs name resolution and single-pass activity bucketing
  const logsPage = await runJsonHandler(
    auditLogHandlers,
    'GET */v1/audit-logs',
    'http://localhost/v1/audit-logs?limit=10&offset=0',
  )
  assert.equal(logsPage.status, 200)
  assert.ok(logsPage.body.entries.length > 0)
  const withResource = logsPage.body.entries.find(
    (entry) => entry.resource_id && Object.keys(entry.names).length > 0,
  )
  assert.ok(withResource, 'expected resolved resource names on audit entry')

  const activity = await runJsonHandler(
    auditLogHandlers,
    'GET */v1/audit-logs/activity',
    'http://localhost/v1/audit-logs/activity?days=14&utc_offset_minutes=0',
  )
  assert.equal(activity.status, 200)
  assert.equal(activity.body.days.length, 14)
  const daySum = activity.body.days.reduce((sum, day) => sum + day.count, 0)
  assert.equal(daySum, activity.body.total)

  // 4. Setup readyz endpoint
  const ready = await runJsonHandler(
    setupHandlers,
    'GET */readyz',
    'http://localhost/readyz',
  )
  assert.equal(ready.status, 200)
  assert.equal(ready.body.ok, true)
  assert.equal(ready.body.database, true)
  assert.equal(ready.body.encryption, true)
  assert.equal(ready.body.migrations, true)
  assert.equal(ready.body.version, ready.body.package_version)
})
