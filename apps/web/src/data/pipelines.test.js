import assert from 'node:assert/strict'
import { test } from 'bun:test'

import { ownBuild, triggers, trouble } from './pipelines'

const pipeline = (over) => ({
  config_path: '.oore.yaml',
  execution_config: { platforms: ['android', 'ios'] },
  trigger_config: { branches: ['main'], events: ['push'] },
  ...over,
})

test('triggers read as a sentence', () => {
  assert.equal(triggers(pipeline({}), true), 'Pushes to main')
  assert.equal(
    triggers(
      pipeline({
        trigger_config: {
          branches: [],
          events: ['push', 'pull_request', 'tag_push'],
          schedules: [{}],
        },
      }),
      true,
    ),
    'Pushes, pull requests and tags, 1 schedule',
  )
  assert.equal(triggers(pipeline({}), false), 'Run by hand')
})

test('a broken file is named with what is wrong', () => {
  assert.equal(trouble(pipeline({})), undefined)
  assert.equal(
    trouble(
      pipeline({
        workflow: 'release',
        health: {
          state: 'file_missing',
          branch: 'main',
          path: '.oore/ios.yaml',
        },
      }),
    ),
    '.oore/ios.yaml is not on main',
  )
  assert.equal(
    trouble(
      pipeline({
        workflow: 'release',
        health: { state: 'workflow_missing', branch: 'main' },
      }),
    ),
    '.oore.yaml has no workflow release',
  )
})

test('a pipeline with no file builds from its own settings, which is not trouble', () => {
  const starter = pipeline({
    health: { state: 'file_missing', branch: 'main' },
  })
  assert.equal(trouble(starter), undefined)
  assert.equal(
    ownBuild(starter),
    'Android and iOS, until .oore.yaml is on main',
  )
  assert.equal(ownBuild(pipeline({})), undefined)
  assert.equal(
    ownBuild(
      pipeline({
        workflow: 'release',
        health: { state: 'file_missing', branch: 'main' },
      }),
    ),
    undefined,
  )
})
