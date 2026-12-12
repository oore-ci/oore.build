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

const rootDir = fileURLToPath(new URL('../../../../../', import.meta.url))
let screenDiagnostics = []
let kitDiagnostics = []

beforeAll(() => {
  mkdirSync(probe, { recursive: true })
  mkdirSync(kitProbe, { recursive: true })
  cpSync(`${here}fixtures/breaks-every-rule.tsx.txt`, `${probe}/probe.tsx`)
  cpSync(`${here}fixtures/native-controls.tsx.txt`, `${kitProbe}/probe.tsx`)

  const run = spawnSync(
    process.execPath,
    [
      'x',
      'oxlint',
      '-f',
      'json',
      `${probe}/probe.tsx`,
      `${kitProbe}/probe.tsx`,
    ],
    {
      cwd: rootDir,
      encoding: 'utf8',
    },
  )
  assert.equal(run.error, undefined, run.error?.message)
  assert.ok(run.stdout, `oxlint produced no JSON output: ${run.stderr}`)
  const parsed = JSON.parse(run.stdout)
  screenDiagnostics = parsed.diagnostics.filter(
    (entry) =>
      entry.filename.endsWith('src/screens/probe.tsx') &&
      entry.code?.startsWith('kit('),
  )
  kitDiagnostics = parsed.diagnostics.filter(
    (entry) =>
      entry.filename.endsWith('src/kit/probe.tsx') &&
      entry.code?.startsWith('kit('),
  )
})

afterAll(() => {
  rmSync(`${here}.probe`, { recursive: true, force: true })
})

test('every kit rule fires on a screen that breaks it', () => {
  const found = (rule, text) =>
    screenDiagnostics.some(
      (entry) => entry.code === `kit(${rule})` && entry.message.includes(text),
    )

  assert.ok(found('no-class', '`class`'), JSON.stringify(screenDiagnostics))
  assert.ok(found('no-class', '`style`'), JSON.stringify(screenDiagnostics))
  assert.ok(found('kit-only', '<div>'), JSON.stringify(screenDiagnostics))
  assert.ok(
    found('kit-only', '"@ui-sdk/solid/select"'),
    JSON.stringify(screenDiagnostics),
  )
  assert.ok(
    found('kit-only', '"../kit/button"'),
    JSON.stringify(screenDiagnostics),
  )
  assert.ok(found('no-prose', '13 words'), JSON.stringify(screenDiagnostics))
  assert.ok(
    found('max-sections', '4 sections'),
    JSON.stringify(screenDiagnostics),
  )
  // The link, the kit import and the short strings are all allowed.
  assert.equal(screenDiagnostics.length, 7, JSON.stringify(screenDiagnostics))
})

test('sdk-controls fires on native controls and widget roles anywhere in the app', () => {
  const found = (text) =>
    kitDiagnostics.some(
      (entry) =>
        entry.code === 'kit(sdk-controls)' && entry.message.includes(text),
    )

  assert.ok(found('<label>'), JSON.stringify(kitDiagnostics))
  assert.ok(found('<input>'), JSON.stringify(kitDiagnostics))
  assert.ok(found('<button>'), JSON.stringify(kitDiagnostics))
  assert.ok(found('role="switch"'), JSON.stringify(kitDiagnostics))
  // The form, the group role and the UI SDK's Button are allowed.
  assert.equal(kitDiagnostics.length, 4, JSON.stringify(kitDiagnostics))
})
