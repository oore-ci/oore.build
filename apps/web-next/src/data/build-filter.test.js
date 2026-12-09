import assert from 'node:assert/strict'
import { test } from 'bun:test'
import {
  appChoices,
  askedFrom,
  askedLine,
  askedQuery,
  askedWords,
  isAsked,
  personChoices,
} from './build-filter.ts'

const apps = [
  { id: 'p2', name: 'NativePayments' },
  { id: 'p1', name: 'FlutterShop' },
]

test('the address says what the list is narrowed to', () => {
  assert.deepEqual(askedFrom({}), { app: '', branch: '', by: '' })
  const asked = askedFrom({
    app: 'p1',
    branch: [' main ', 'x'],
    by: 'Mona Lisa',
  })
  assert.deepEqual(asked, { app: 'p1', branch: 'main', by: 'Mona Lisa' })
  assert.equal(isAsked(asked), true)
  assert.equal(isAsked(askedFrom({})), false)
})

test('only the parts that narrow are asked for', () => {
  assert.deepEqual(askedQuery(askedFrom({ branch: 'main' })), {
    project_id: undefined,
    branch: 'main',
    actor: undefined,
  })
  assert.deepEqual(askedWords({ app: 'p1', branch: '  ', by: '' }), {
    app: 'p1',
    branch: undefined,
    by: undefined,
  })
})

test('the page names the filter in a line', () => {
  assert.equal(
    askedLine({ app: 'p1', branch: 'main', by: 'Mona Lisa' }, apps),
    'FlutterShop · main · Mona Lisa',
  )
  assert.equal(askedLine({ app: 'gone', branch: '', by: '' }, apps), 'One app')
  assert.equal(askedLine({ app: '', branch: '', by: '' }, apps), undefined)
})

test('apps are picked by name, after every app', () => {
  assert.deepEqual(
    appChoices(apps).map((choice) => choice.title),
    ['Every app', 'FlutterShop', 'NativePayments'],
  )
})

test('people are picked after anyone, and the one asked for stays', () => {
  assert.deepEqual(
    personChoices(['ana', 'sam'], '').map((choice) => choice.title),
    ['Anyone', 'ana', 'sam'],
  )
  assert.deepEqual(
    personChoices(['ana'], 'kim').map((choice) => choice.id),
    ['anyone', 'kim', 'ana'],
  )
})
