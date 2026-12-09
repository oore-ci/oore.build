import assert from 'node:assert/strict'
import { test } from 'bun:test'

import { inProgress, progress, workload } from './builds'

const NOW = 1_800_000_000

const build = (over) => ({
  id: 'b',
  build_number: 1,
  status: 'queued',
  queued_at: NOW - 60,
  ...over,
})

test('running builds come first, then the queue in order; blocked ones are left out', () => {
  const moving = inProgress([
    build({ id: 'late', queued_at: NOW - 30 }),
    build({ id: 'early', queued_at: NOW - 600 }),
    build({ id: 'run', status: 'running', started_at: NOW - 90 }),
    build({ id: 'blocked', runner_policy_block_reason: 'instance_paused' }),
    build({ id: 'done', status: 'succeeded' }),
  ])
  assert.deepEqual(
    moving.map((item) => item.id),
    ['run', 'early', 'late'],
  )
})

test('progress says what a build is waiting on', () => {
  assert.equal(
    progress(build({ status: 'running', started_at: NOW - 200 }), NOW),
    'Running 3m',
  )
  assert.equal(progress(build({}), NOW), 'Queued 1m')
  assert.equal(
    progress(
      build({ approval: { state: 'pending', requested_at: NOW - 240 } }),
      NOW,
    ),
    'Waiting for approval 4m',
  )
})

test('the workload line leaves out what is zero', () => {
  assert.equal(
    workload(
      { running: 2, waiting: 4, awaiting_approval: 0 },
      { online_total: 2, total: 4, runners: [] },
    ),
    '2 running · 4 queued · 2 of 4 runners online',
  )
  assert.equal(
    workload(
      { running: 0, waiting: 0, awaiting_approval: 1 },
      { online_total: 1, total: 1, runners: [] },
    ),
    '1 waiting for approval · 1 of 1 runner online',
  )
  assert.equal(
    workload({ running: 0, waiting: 0, awaiting_approval: 0 }, undefined),
    undefined,
  )
})
