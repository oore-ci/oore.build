import assert from 'node:assert/strict'
import { test } from 'bun:test'

import {
  agentNeeds,
  approvalNeeds,
  blockedBuilds,
  blockedNeeds,
  failingNeeds,
  feedbackNeeds,
  ranked,
  signingNeeds,
  testflightNeeds,
} from './needs'

const NOW = 1_800_000_000
const DAY = 86_400

const build = (over) => ({
  id: 'b1',
  project_id: 'p1',
  status: 'queued',
  queued_at: NOW - 300,
  context: { project_name: 'FlutterShop' },
  ...over,
})

test('only active builds with a block reason are blocked, oldest first', () => {
  const blocked = blockedBuilds([
    build({ id: 'new', runner_policy_block_reason: 'instance_paused' }),
    build({
      id: 'old',
      queued_at: NOW - 900,
      runner_policy_block_reason: 'instance_paused',
    }),
    build({ id: 'free' }),
    build({
      id: 'done',
      status: 'failed',
      runner_policy_block_reason: 'instance_paused',
    }),
  ])
  assert.deepEqual(
    blocked.map((item) => item.id),
    ['old', 'new'],
  )
})

test('a pause is one item for the instance; other blocks are one per app', () => {
  const found = blockedNeeds(
    [
      build({ id: 'a', runner_policy_block_reason: 'instance_paused' }),
      build({ id: 'b', runner_policy_block_reason: 'instance_paused' }),
      build({
        id: 'c',
        project_id: 'p2',
        context: { project_name: 'Admin' },
        runner_policy_block_reason: 'repository_unavailable',
      }),
    ],
    NOW,
  )
  assert.deepEqual(
    found.map((item) => [item.key, item.title, item.meta]),
    [
      ['instance-paused', 'Mac builds are paused', '2 builds waiting · 5m'],
      [
        'blocked-p2',
        'Admin builds are blocked',
        "Oore can't check out the source · 1 build waiting · 5m",
      ],
    ],
  )
})

test('failing pipelines fold into one item per app', () => {
  const pipeline = (over) => ({
    project_id: 'p1',
    project_name: 'FlutterShop',
    pipeline_name: 'Android',
    current_streak: 3,
    last_failed_build_id: 'b48',
    last_failed_build_number: 48,
    last_failed_at: NOW - 7200,
    ...over,
  })
  const found = failingNeeds(
    [
      pipeline({}),
      pipeline({ pipeline_name: 'iOS', current_streak: 1 }),
      pipeline({ project_id: 'p2', project_name: 'Admin', current_streak: 1 }),
      pipeline({ project_id: 'p3', current_streak: 0 }),
    ],
    NOW,
  )
  assert.deepEqual(
    found.map((item) => [item.title, item.meta]),
    [
      ['FlutterShop builds are failing', '2 pipelines failing · #48 · 2h'],
      ['Admin builds are failing', 'Android last build failed · #48 · 2h'],
    ],
  )
})

test('signing reminders turn red in the last week', () => {
  const expiry = (band, days, over) => ({
    key: `id:${band}`,
    projectId: 'p1',
    identityName: 'Release key',
    what: 'Distribution certificate',
    expiresAt: NOW + days * DAY,
    band,
    ...over,
  })
  const found = signingNeeds(
    [expiry('expired', -1), expiry('week', 1), expiry('month', 20)],
    new Map([['p1', 'FlutterShop']]),
    NOW,
  )
  assert.deepEqual(
    found.map((item) => [item.is, item.title]),
    [
      ['bad', 'FlutterShop: distribution certificate expired'],
      ['bad', 'FlutterShop: distribution certificate expires tomorrow'],
      ['need', 'FlutterShop: distribution certificate expires in 20 days'],
    ],
  )

  const folded = signingNeeds(
    [
      expiry('month', 20),
      expiry('month', 21, { what: 'Profile for com.acme.shop' }),
      expiry('month', 21, { what: 'Profile for com.acme.shop.widgets' }),
    ],
    new Map([['p1', 'FlutterShop']]),
    NOW,
  )
  assert.deepEqual(
    folded.map((item) => [item.title, item.meta]),
    [
      [
        'FlutterShop: Release key signing expires in 20 days',
        'certificate · 2 profiles',
      ],
    ],
  )
})

test('a TestFlight build two weeks out waits; in its last days it is red', () => {
  const release = {
    id: 'r1',
    project_id: 'p1',
    project_name: 'FlutterShop',
    track: 'Beta testers',
    version_name: '2.4.0',
    version_code: 12,
  }
  const found = testflightNeeds(
    [
      { release, expiresAt: NOW + 10 * DAY, band: 'fortnight' },
      { release, expiresAt: NOW + 2 * DAY, band: 'days' },
    ],
    NOW,
  )
  assert.deepEqual(
    found.map((item) => [item.is, item.title]),
    [
      ['need', 'FlutterShop: TestFlight 2.4.0 (12) expires in 10 days'],
      ['bad', 'FlutterShop: TestFlight 2.4.0 (12) expires in 2 days'],
    ],
  )
})

test('tester notes group by build and quote the newest', () => {
  const note = (id, at, message) => ({
    project_id: 'p1',
    project_name: 'FlutterShop',
    build_number: 146,
    feedback: { id, build_id: 'b146', created_at: at, message },
  })
  const found = feedbackNeeds(
    [
      note('f1', NOW - 3600, 'Older'),
      note('f2', NOW - 60, 'Crash on checkout'),
    ],
    NOW,
  )
  assert.deepEqual(
    found.map((item) => [item.title, item.meta]),
    [['FlutterShop #146: 2 tester notes', 'Crash on checkout · 1m']],
  )
})

test('only approvals from the inbox need you, and broken things rank first', () => {
  const approvals = approvalNeeds(
    [
      {
        id: 'approval:b144',
        kind: 'approval',
        title: 'Build #144 waits for your approval',
        detail: 'v2.4.0',
        project_id: 'p1',
        project_name: 'FlutterShop',
        build_id: 'b144',
        at: NOW - 240,
      },
      {
        id: 'failed:b48',
        kind: 'failed_build',
        title: 'Build #48 failed',
        detail: '',
        project_id: 'p1',
        project_name: 'FlutterShop',
        build_id: 'b48',
        at: NOW - 240,
      },
    ],
    NOW,
  )
  assert.deepEqual(
    approvals.map((item) => [item.title, item.meta]),
    [['FlutterShop: Build #144 waits for your approval', 'v2.4.0 · 4m']],
  )
  const order = ranked([
    ...approvals,
    { key: 'x', is: 'bad', title: 'Broken', meta: '', verb: 'Open' },
  ])
  assert.deepEqual(
    order.map((item) => item.is),
    ['bad', 'need'],
  )
})

test('an agent call needs you only while it waits and you may decide', () => {
  const request = (over) => ({
    id: 'a1',
    status: 'pending',
    can_decide: true,
    summary: 'Raise a store release to 50%',
    token_name: 'Release automation',
    project_id: 'p1',
    project_name: 'FlutterShop',
    created_at: NOW - 360,
    ...over,
  })
  const needs = agentNeeds(
    [
      request({}),
      request({ id: 'a2', can_decide: false }),
      request({ id: 'a3', status: 'approved' }),
    ],
    NOW,
  )
  assert.deepEqual(
    needs.map((need) => [need.title, need.meta, need.href]),
    [
      [
        'Release automation asks: Raise a store release to 50%',
        'FlutterShop · 6m',
        '/approvals/a1',
      ],
    ],
  )
})
