import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, test } from 'bun:test'

const here = fileURLToPath(new URL('.', import.meta.url))
// The rules apply to `src/screens/**`, so the copy has to live under one.
const probe = `${here}.probe/src/screens`
// `sdk-controls` applies to the whole app, the kit included.
const kitProbe = `${here}.probe/src/kit`

beforeAll(() => {
  mkdirSync(probe, { recursive: true })
  mkdirSync(kitProbe, { recursive: true })
  cpSync(`${here}fixtures/breaks-every-rule.tsx.txt`, `${probe}/probe.tsx`)
  cpSync(`${here}fixtures/native-controls.tsx.txt`, `${kitProbe}/probe.tsx`)
})

const lint = (file) =>
  spawnSync('bunx', ['oxlint', file], {
    cwd: fileURLToPath(new URL('../../../../../', import.meta.url)),
    encoding: 'utf8',
  })

afterAll(() => {
  rmSync(`${here}.probe`, { recursive: true, force: true })
})

test('every kit rule fires on a screen that breaks it', () => {
  const run = lint(`${probe}/probe.tsx`)
  const report = run.stdout.replaceAll(/\s+/g, ' ')
  const found = (rule, text) =>
    new RegExp(`kit\\(${rule}\\)[^×]*${text}`).test(report)

  assert.ok(found('no-class', '`class`'), run.stdout)
  assert.ok(found('no-class', '`style`'), run.stdout)
  assert.ok(found('kit-only', '<div>'), run.stdout)
  assert.ok(found('kit-only', '"@ui-sdk/solid/select"'), run.stdout)
  assert.ok(found('kit-only', '"../kit/button"'), run.stdout)
  assert.ok(found('no-prose', '13 words'), run.stdout)
  assert.ok(found('max-sections', '4 sections'), run.stdout)
  // The link, the kit import and the short strings are all allowed.
  assert.equal(report.match(/kit\(/g)?.length, 7, run.stdout)
})

test('sdk-controls fires on native controls and widget roles anywhere in the app', () => {
  const run = lint(`${kitProbe}/probe.tsx`)
  const report = run.stdout.replaceAll(/\s+/g, ' ')
  const found = (text) =>
    new RegExp(`kit\\(sdk-controls\\)[^×]*${text}`).test(report)

  assert.ok(found('<label>'), run.stdout)
  assert.ok(found('<input>'), run.stdout)
  assert.ok(found('<button>'), run.stdout)
  assert.ok(found('role="switch"'), run.stdout)
  // The form, the group role and the UI SDK's Button are allowed.
  assert.equal(report.match(/kit\(/g)?.length, 4, run.stdout)
})
