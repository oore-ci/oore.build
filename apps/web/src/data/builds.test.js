import assert from 'node:assert/strict'
import { test } from 'bun:test'

import {
  inProgress,
  listState,
  outcome,
  progress,
  verdict,
  workload,
} from './builds'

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

test('the verdict names the step a build is in or stopped at', () => {
  const step = (title, status) => ({ name: title, title, status, lines: [] })
  assert.deepEqual(
    verdict(
      build({ status: 'running', started_at: NOW - 187 }),
      [step('Build Android', 'running')],
      undefined,
      NOW,
    ),
    { is: 'run', text: 'Running Build Android', meta: '3m 07s' },
  )
  assert.deepEqual(
    verdict(
      build({
        status: 'failed',
        started_at: NOW - 1464,
        finished_at: NOW - 300,
      }),
      [step('Build Android', 'failed')],
      undefined,
      NOW,
    ),
    {
      is: 'bad',
      text: 'Failed at Build Android',
      meta: 'after 19m 24s · 5m ago',
    },
  )
  assert.deepEqual(
    verdict(
      build({}),
      [],
      { ahead: 2, running: 1, estimated_wait_seconds: 240 },
      NOW,
    ),
    { is: 'wait', text: 'Queued', meta: 'Behind 2 builds · about 4m' },
  )
  assert.deepEqual(
    verdict(
      build({ runner_policy_block_reason: 'instance_paused' }),
      [],
      undefined,
      NOW,
    ),
    {
      is: 'bad',
      text: 'Blocked: Direct runner paused',
      meta: 'Queued 1m ago',
    },
  )
})

test('a finished row ends with how it went', () => {
  assert.deepEqual(
    outcome(
      build({
        status: 'failed',
        finished_at: NOW - 300,
        step_results: [
          { name: 'checkout', status: 'succeeded' },
          { name: 'publish-play', status: 'failed' },
        ],
      }),
      NOW,
    ),
    { bad: 'Failed at Upload to Google Play', rest: '5m ago' },
  )
  assert.deepEqual(
    outcome(
      build({
        status: 'succeeded',
        started_at: NOW - 1260,
        finished_at: NOW - 240,
      }),
      NOW,
    ),
    { bad: undefined, rest: '17m 00s · 4m ago' },
  )
  assert.equal(listState(build({ approval: { state: 'pending' } })), 'need')
})
