import { describe, expect, test } from 'bun:test'
import {
  givenRole,
  otherRoles,
  split,
  standing,
  userEmail,
  userName,
  userState,
} from './users'

const user = (over) => ({
  email: 'dana@example.com',
  display_name: 'Dana Kim',
  role: 'developer',
  status: 'active',
  kind: 'person',
  ...over,
})

describe('accounts in words', () => {
  test('a name, and the email only beside a name', () => {
    expect(userName(user({}))).toBe('Dana Kim')
    expect(userEmail(user({}))).toBe('dana@example.com')
    expect(userName(user({ display_name: null }))).toBe('dana@example.com')
    expect(userEmail(user({ display_name: null }))).toBeUndefined()
    expect(userEmail(user({ kind: 'service' }))).toBeUndefined()
  })

  test('role and standing', () => {
    expect(standing(user({}))).toBe('Developer')
    expect(standing(user({ status: 'invited', role: 'qa_viewer' }))).toBe(
      'QA viewer · Invited',
    )
    expect(userState(user({ status: 'disabled' }))).toBe('skip')
    expect(userState(user({ status: 'invited' }))).toBe('wait')
    expect(userState(user({}))).toBe('none')
  })

  test('where an account can move', () => {
    expect(otherRoles(user({})).map((role) => role.id)).toEqual([
      'admin',
      'qa_viewer',
    ])
    expect(otherRoles(user({ role: 'owner' }))).toEqual([])
    expect(otherRoles(user({ status: 'disabled' }))).toEqual([])
    expect(givenRole('admin')).toBe('admin')
    expect(givenRole('owner')).toBeUndefined()
  })

  test('people apart from service accounts', () => {
    const sorted = split([
      user({ id: 'a' }),
      user({ id: 'b', kind: 'service' }),
    ])
    expect(sorted.people.map((one) => one.id)).toEqual(['a'])
    expect(sorted.services.map((one) => one.id)).toEqual(['b'])
  })
})
