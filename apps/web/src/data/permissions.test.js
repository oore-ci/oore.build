import assert from 'node:assert/strict'
import { test } from 'bun:test'

import { buildsIn, can, isTester, manages, seesEveryApp } from './permissions'

const ALL_PERMISSIONS = [
  'api_tokens:write',
  'builds:read',
  'builds:write',
  'integrations:write',
  'projects:write',
  'runners:read',
  'runners:write',
]

test('can enforces instance role matrix across every permission', () => {
  for (const permission of ALL_PERMISSIONS) {
    assert.equal(can('owner', permission), true)
    assert.equal(can('admin', permission), true)
    assert.equal(can(undefined, permission), false)
  }

  assert.deepEqual(
    ALL_PERMISSIONS.filter((permission) => can('developer', permission)),
    ['api_tokens:write', 'builds:read', 'builds:write', 'runners:read'],
  )
  assert.deepEqual(
    ALL_PERMISSIONS.filter((permission) => can('qa_viewer', permission)),
    ['builds:read'],
  )
})

test('instance and project role helpers distinguish visibility and management rights', () => {
  assert.equal(seesEveryApp('owner'), true)
  assert.equal(seesEveryApp('admin'), true)
  assert.equal(seesEveryApp('developer'), false)
  assert.equal(seesEveryApp('qa_viewer'), false)
  assert.equal(seesEveryApp(undefined), false)

  assert.equal(buildsIn('maintainer'), true)
  assert.equal(buildsIn('developer'), true)
  assert.equal(buildsIn('viewer'), false)

  assert.equal(manages('maintainer'), true)
  assert.equal(manages('developer'), false)
  assert.equal(manages('viewer'), false)

  assert.equal(isTester('qa_viewer'), true)
  assert.equal(isTester('developer'), false)
  assert.equal(isTester(undefined), false)
})
