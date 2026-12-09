import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { failedTests, testsLine, unlisted } from './tests.ts'

const run = (number, status) => ({
  build_id: `b${number}`,
  build_number: number,
  status,
})

const failure = (over = {}) => ({
  suite: 'test/cart_test.dart',
  name: 'Cart total includes tax',
  step: 'flutter test',
  message: 'Expected: <42>\n  Actual: <41>',
  flaky: false,
  history: [],
  ...over,
})

test('the page line counts what passed, or what failed of all', () => {
  assert.equal(testsLine(undefined), undefined)
  assert.equal(testsLine({ total: 0, passed: 0, failed: 0 }), undefined)
  assert.deepEqual(testsLine({ total: 47, passed: 46, failed: 0 }), {
    failed: false,
    text: '46 passed',
  })
  assert.deepEqual(testsLine({ total: 47, passed: 44, failed: 2 }), {
    failed: true,
    text: '2 of 47 failed',
  })
})

test('a failure says its message on one line', () => {
  const [row] = failedTests({ failures: [failure()] })
  assert.equal(row.said, 'Expected: <42> Actual: <41>')
  assert.equal(row.file, 'test/cart_test.dart')
  assert.equal(row.aside, undefined)
})

test('a test that ran before says how often it fails', () => {
  const history = [run(1, 'failed'), run(2, 'passed'), run(3, 'failed')]
  const [plain, flaky, once] = failedTests({
    failures: [
      failure({ history }),
      failure({ name: 'Other', history, flaky: true }),
      failure({ name: 'Third', flaky: true }),
    ],
  })
  assert.equal(plain.aside, 'Failed 2 of last 3')
  assert.equal(flaky.aside, 'Flaky · failed 2 of last 3')
  assert.equal(once.aside, 'Flaky')
})

test('where a test ran shows only when tests ran in several places', () => {
  const steps = [
    { step: 'Unit tests' },
    { step: 'UI tests (Android)', device: 'pixel_7 (API 36)' },
  ]
  const [onDevice, onHost] = failedTests({
    steps,
    failures: [
      failure({ step: 'UI tests (Android)' }),
      failure({ name: 'Other', step: 'Unit tests' }),
    ],
  })
  assert.equal(onDevice.aside, 'pixel_7 (API 36)')
  assert.equal(onHost.aside, 'Unit tests')
  const [alone] = failedTests({
    steps: [{ step: 'flutter test' }],
    failures: [failure()],
  })
  assert.equal(alone.aside, undefined)
})

test('failures the daemon did not keep are counted', () => {
  assert.equal(
    unlisted({ summary: { failed: 5 }, failures: [failure(), failure()] }),
    '3 more in the log',
  )
  assert.equal(
    unlisted({ summary: { failed: 1 }, failures: [failure()] }),
    undefined,
  )
  assert.equal(unlisted(undefined), undefined)
})
