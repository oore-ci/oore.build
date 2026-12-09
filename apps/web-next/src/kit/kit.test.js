import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'bun:test'

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')

// The kit is closed. A new export is a new thing every screen may use, so it
// is added here on purpose, in a change that says why the fourteen parts a
// screen has were not enough. (Notice, the fifteenth, belongs to the shell.)
const PARTS = [
  'Button',
  'Empty',
  'Field',
  'Log',
  'Menu',
  'Page',
  'Row',
  'Section',
  'Sheet',
  'State',
  'Steps',
  'Table',
  'Tabs',
  'useOverlays', // Confirm, and the toast line
]
// Qr: a tester on a computer gets the install page onto a phone.
const VALUES = ['Bad', 'Copy', 'Mono', 'Qr']
const HELPERS = ['Pending', 'took']

test('the kit exports exactly its parts, values and helpers', () => {
  const exported = [...read('./index.ts').matchAll(/export \{([^}]*)\}/g)]
    .flatMap((match) => match[1].split(','))
    .map((name) => name.trim())
    .filter((name) => name && !name.startsWith('type '))
  const byName = (a, b) => a.localeCompare(b)
  assert.deepEqual(
    exported.toSorted(byName),
    [...PARTS, ...VALUES, ...HELPERS].toSorted(byName),
  )
})

test('colours live in the tokens and nowhere else', () => {
  const rules = read('./kit.css').replaceAll(/:root[^{]*\{[^}]*\}/g, '')
  assert.deepEqual(rules.match(/#[0-9a-f]{3,8}\b/gi), null)
})
