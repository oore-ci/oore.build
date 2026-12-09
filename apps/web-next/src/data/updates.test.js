import { expect, test } from 'bun:test'
import {
  changes,
  checkLine,
  fixCommand,
  standing,
  stepLine,
  upToDate,
  versionLine,
} from './updates'

const release = {
  phase: 'idle',
  managed_service: true,
  version: '0.1.0-alpha.24',
  latest_version: '0.1.0-alpha.26',
  update_available: true,
  release_name: 'v0.1.0-alpha.26',
  release_notes: '- fix(web): keep logs in a fixed panel (#777)',
  release_url: 'https://example.com/26',
  changelog_url: 'https://example.com/compare',
}

test('each bullet of the release notes is one change', () => {
  const listed = changes({
    ...release,
    releases: [
      {
        version: '0.1.0-alpha.26',
        release_name: 'v0.1.0-alpha.26',
        release_notes:
          '# v26\n\nChanges:\n\n- feat(web): filters (#767)\n* fix: a key (#775)',
        release_url: 'https://example.com/26',
      },
      {
        version: '0.1.0-alpha.25',
        release_name: 'v0.1.0-alpha.25',
        release_notes: 'No list this time.',
        release_url: 'https://example.com/25',
      },
    ],
  })
  expect(listed.map(({ text, version }) => [text, version])).toEqual([
    ['feat(web): filters (#767)', '0.1.0-alpha.26'],
    ['fix: a key (#775)', '0.1.0-alpha.26'],
    ['v0.1.0-alpha.25', '0.1.0-alpha.25'],
  ])
  expect(listed[0].href).toBe('https://example.com/26')
})

test('without the history, the newest release stands for the changes', () => {
  expect(changes(release).map(({ text }) => text)).toEqual([
    'fix(web): keep logs in a fixed panel (#777)',
  ])
  expect(changes({ ...release, update_available: false })).toEqual([])
  expect(changes(undefined)).toEqual([])
})

test('a long list of changes stops at twelve', () => {
  const notes = Array.from({ length: 20 }, (_, n) => `- change ${n}`).join('\n')
  expect(changes({ ...release, release_notes: notes })).toHaveLength(12)
})

test('only checks that did not pass are listed, failures first', () => {
  const checks = [
    { id: 'a', label: 'A', status: 'pass' },
    { id: 'b', label: 'B', status: 'warn' },
    { id: 'c', label: 'C', status: 'fail' },
  ]
  expect(standing(checks).map(({ id }) => id)).toEqual(['c', 'b'])
  expect(standing(undefined)).toEqual([])
})

test('a fix that names a command offers the command', () => {
  const check = {
    detail: 'The updater is not loaded',
    fix: 'Run `sudo oore setup` on the backend Mac.',
  }
  expect(fixCommand(check)).toBe('sudo oore setup')
  expect(checkLine(check)).toBe('The updater is not loaded')
  expect(checkLine({ detail: 'Off', fix: 'Turn it on in Settings.' })).toBe(
    'Off · Turn it on in Settings.',
  )
})

test('the update says which part it is on', () => {
  expect(stepLine('backend', '0.2.0')).toBe('Updating the backend to 0.2.0')
  expect(stepLine('frontend', '0.2.0')).toBe('Updating the web app to 0.2.0')
  expect(stepLine('reloading', '0.2.0')).toBe('Reloading')
})

test('up to date is told apart from an update that is blocked', () => {
  expect(upToDate({ kind: 'unavailable', reason: 'Up to date' })).toBe(true)
  expect(
    upToDate({
      kind: 'unavailable',
      reason: 'The web app is not a managed service',
    }),
  ).toBe(false)
  expect(
    upToDate({ kind: 'ready', target: '0.2.0', backend: true, frontend: true }),
  ).toBe(false)
})

test('a version is shown with its channel', () => {
  expect(versionLine({ version: '0.1.54-alpha.4', channel: 'alpha' })).toBe(
    '0.1.54-alpha.4 · alpha',
  )
  expect(versionLine({ version: '0.1.54' })).toBe('0.1.54')
  expect(versionLine({})).toBeUndefined()
  expect(versionLine(undefined)).toBeUndefined()
})
