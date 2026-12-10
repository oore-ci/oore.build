import { expect, test } from 'bun:test'
import { accountLine, buildEvents, personName, withChoice } from './account'

test('a person goes by their name, or their email without one', () => {
  const named = {
    display_name: 'Alex Chen',
    email: 'alex@example.com',
    role: 'owner',
  }
  const unnamed = {
    display_name: ' ',
    email: 'sam@example.com',
    role: 'developer',
  }
  expect(personName(named)).toBe('Alex Chen')
  expect(accountLine(named)).toBe('alex@example.com · Owner')
  expect(personName(unnamed)).toBe('sam@example.com')
  expect(accountLine(unnamed)).toBe('Developer')
})

test('one changed choice keeps the others as they were', () => {
  const before = {
    approvals: true,
    browser: true,
    email: false,
    followed_releases: true,
    my_builds: 'failed',
    weekly_digest: false,
  }
  expect(withChoice(before, { email: true })).toEqual({
    ...before,
    email: true,
  })
  expect(buildEvents('all')).toBe('all')
  expect(buildEvents('sometimes')).toBeUndefined()
})
