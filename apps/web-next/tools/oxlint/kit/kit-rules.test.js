import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, test } from 'bun:test'

const here = fileURLToPath(new URL('.', import.meta.url))
// The rules apply to `src/screens/**`, so the copy has to live under one.
const probe = `${here}.probe/src/screens`

beforeAll(() => {
  mkdirSync(probe, { recursive: true })
  cpSync(`${here}fixtures/breaks-every-rule.tsx.txt`, `${probe}/probe.tsx`)
})

afterAll(() => {
  rmSync(`${here}.probe`, { recursive: true, force: true })
})

test('every kit rule fires on a screen that breaks it', () => {
  const run = spawnSync('bunx', ['oxlint', `${probe}/probe.tsx`], {
    cwd: fileURLToPath(new URL('../../../../../', import.meta.url)),
    encoding: 'utf8',
  })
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
