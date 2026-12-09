import assert from 'node:assert/strict'
import { test } from 'bun:test'
import {
  codeParts,
  explanationPoll,
  fixSteps,
  mayAskAgain,
  modelName,
  worthAsking,
  writtenBy,
} from './explanation.ts'

test('a model is named as people say it', () => {
  assert.equal(modelName('claude-opus-5-5-20261101'), 'Claude Opus 5.5')
  assert.equal(modelName('llama-4'), 'llama-4')
  assert.equal(
    writtenBy({ model: 'claude-haiku-5-5', confidence: 'medium' }),
    'Claude Haiku 5.5 · medium confidence',
  )
  assert.equal(writtenBy({ model: 'llama-4' }), 'llama-4')
})

test('a new explanation waits five minutes', () => {
  assert.equal(mayAskAgain({ finished_at: 1000 }, 1100), false)
  assert.equal(mayAskAgain({ finished_at: 1000 }, 1300), true)
  assert.equal(mayAskAgain({}, 1100), true)
})

test('a build with nothing to read is not asked about again', () => {
  assert.equal(worthAsking({ error: { code: 'nothing_to_explain' } }), false)
  assert.equal(worthAsking({ error: { code: 'provider_error' } }), true)
  assert.equal(worthAsking({}), true)
})

test('it is asked for while it is written or may still arrive', () => {
  assert.equal(explanationPoll({ status: 'pending' }, 1000, 5000), 2000)
  assert.equal(explanationPoll(null, 1000, 1060), 5000)
  assert.equal(explanationPoll(null, 1000, 1500), false)
  assert.equal(explanationPoll(null, undefined, 1500), false)
  assert.equal(explanationPoll(undefined, 1000, 1060), false)
  assert.equal(explanationPoll({ status: 'ready' }, 1000, 1060), false)
})

test('what sits between backticks is code', () => {
  assert.deepEqual(codeParts('Run `flutter test` locally.'), [
    { text: 'Run ', code: false },
    { text: 'flutter test', code: true },
    { text: ' locally.', code: false },
  ])
  assert.deepEqual(codeParts('`a` then `b`'), [
    { text: 'a', code: true },
    { text: ' then ', code: false },
    { text: 'b', code: true },
  ])
  assert.deepEqual(codeParts('Plain.'), [{ text: 'Plain.', code: false }])
})

test('fix steps are numbered', () => {
  assert.deepEqual(fixSteps({ fix_steps: ['Do this', 'Then that'] }), [
    { id: '0', text: '1. Do this' },
    { id: '1', text: '2. Then that' },
  ])
  assert.deepEqual(fixSteps({}), [])
})
