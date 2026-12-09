import assert from 'node:assert/strict'
import { test } from 'bun:test'
import {
  activeFreeze,
  freezeLine,
  mayLift,
  promotionRefusal,
  promotionsOf,
  promotionSource,
  promotionTargets,
} from './promotions.ts'

const track = (id, over = {}) => ({
  id,
  name: id,
  store: 'google_play',
  promotable: true,
  approval_required: false,
  ...over,
})
const out = (id, over = {}) => ({
  id,
  store: 'google_play',
  track: 'internal',
  state: 'complete',
  ...over,
})
const release = { id: 'r1', environment_id: 'internal', build_id: 'b1' }

test('a release is promoted from its track while it is what is out there', () => {
  const tracks = [
    track('internal', { latest_release: out('r1') }),
    track('beta'),
  ]
  assert.equal(promotionSource(tracks, release)?.id, 'internal')
  assert.equal(promotionSource(tracks, { ...release, id: 'older' }), undefined)
  assert.equal(
    promotionSource(tracks, { ...release, build_id: null }),
    undefined,
  )
  assert.equal(
    promotionSource(tracks, { ...release, environment_id: null }),
    undefined,
  )
  const failed = [
    track('internal', { latest_release: out('r1', { state: 'failed' }) }),
  ]
  assert.equal(promotionSource(failed, release), undefined)
  const store = [
    track('internal', {
      latest_release: out('r1', { store: 'app_store', track: 'app_store' }),
    }),
  ]
  assert.equal(promotionSource(store, release), undefined)
})

test('it goes forward first, within its store', () => {
  const tracks = [
    track('alpha'),
    track('internal'),
    track('beta'),
    track('testflight', { store: 'app_store' }),
    track('frozen', { promotable: false }),
    track('production', { approval_required: true }),
  ]
  const ids = (manages) =>
    promotionTargets(tracks, tracks[1], manages).map((item) => item.id)
  assert.deepEqual(ids(true), ['beta', 'production', 'alpha'])
  // Someone who can only ask gets the tracks where someone approves.
  assert.deepEqual(ids(false), ['production'])
  // From the last track there is no step forward to offer.
  assert.deepEqual(promotionTargets(tracks, tracks[5], true), [])
})

test('the two refusals people cause get their own words', () => {
  assert.equal(
    promotionRefusal({ error: 'x', code: 'promotion_pending' }),
    'This promotion already waits for approval',
  )
  assert.equal(
    promotionRefusal({ error: 'Releases are frozen', code: 'release_frozen' }),
    'Releases are frozen',
  )
  assert.equal(
    promotionRefusal(new Error('boom')),
    'Could not promote the release',
  )
})

test('a release lists its promotions, open ones first', () => {
  const promotion = (id, state, over = {}) => ({
    id,
    state,
    source_release_id: 'r1',
    environment_name: 'Beta',
    created_at: 100,
    can_decide: true,
    ...over,
  })
  const rows = promotionsOf(
    [
      promotion('done', 'completed', { created_at: 300, release_id: 'r2' }),
      promotion('other', 'pending', { source_release_id: 'r9' }),
      promotion('waits', 'pending', {
        requested_by_email: 'ana@example.com',
        reason: 'QA signed off',
      }),
      promotion('broke', 'failed', { created_at: 200, error: 'Play refused' }),
    ],
    'r1',
  )
  assert.deepEqual(
    rows.map((row) => [row.id, row.state, row.title, row.decides]),
    [
      ['waits', 'need', 'Promotion to Beta waits for approval', true],
      ['done', 'ok', 'Promoted to Beta', false],
      ['broke', 'bad', 'Promotion to Beta failed', false],
    ],
  )
  assert.equal(rows[0].meta, 'ana@example.com · QA signed off')
  assert.equal(rows[1].releaseId, 'r2')
  assert.equal(rows[2].meta, 'Play refused')
})

test('an app is held by its own freeze, else the one on every app', () => {
  const every = { id: 'f0', reason: 'Holidays' }
  const own = { id: 'f1', project_id: 'p1', reason: 'Sale weekend' }
  assert.equal(activeFreeze([every, own], 'p1'), own)
  assert.equal(activeFreeze([every, own], 'p2'), every)
  assert.equal(activeFreeze([own], 'p2'), undefined)
  assert.deepEqual(
    freezeLine(
      { ...own, created_at: 1000, created_by_email: 'ana@example.com' },
      8200,
    ),
    {
      text: 'Releases are frozen: Sale weekend',
      meta: 'ana@example.com · 2h ago',
    },
  )
  assert.equal(
    freezeLine({ ...every, created_at: 1000 }, 1000).text,
    'Every app’s releases are frozen: Holidays',
  )
  assert.equal(mayLift(own, { manages: true, everyApp: false }), true)
  assert.equal(mayLift(every, { manages: true, everyApp: false }), false)
  assert.equal(mayLift(every, { manages: false, everyApp: true }), true)
})
