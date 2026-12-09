import { describe, expect, test } from 'bun:test'
import {
  candidates,
  editGroup,
  groupBody,
  memberCount,
  memberLine,
} from './testers'

const member = (name) => ({
  user_id: name.toLowerCase(),
  email: `${name.toLowerCase()}@acme.dev`,
  name,
})

describe('tester groups', () => {
  test('who is in a group, in one line', () => {
    const few = { members: [member('Priya'), { ...member('Sam'), name: null }] }
    expect(memberLine(few)).toBe('Priya, sam@acme.dev')
    expect(memberCount(few)).toBe('2 people')
    const many = {
      members: ['A', 'B', 'C', 'D', 'E', 'F'].map(member),
    }
    expect(memberLine(many)).toBe('A, B, C, D and 2 more')
    expect(memberCount({ members: [] })).toBe('No one yet')
    expect(memberCount({ members: [member('A')] })).toBe('1 person')
  })

  test('an edit sends the trimmed name and member ids', () => {
    const edit = editGroup({
      id: 'g1',
      name: 'QA',
      members: [member('Priya')],
    })
    expect(groupBody({ ...edit, name: ' QA team ' })).toEqual({
      name: 'QA team',
      member_user_ids: ['priya'],
    })
  })

  test('only active people are offered, and members stay', () => {
    const users = [
      {
        id: 'a',
        email: 'a@x',
        display_name: 'Ada',
        status: 'active',
        kind: 'human',
      },
      {
        id: 'b',
        email: 'b@x',
        display_name: null,
        status: 'disabled',
        kind: 'human',
      },
      {
        id: 'c',
        email: 'c@x',
        display_name: null,
        status: 'disabled',
        kind: 'human',
      },
      {
        id: 'bot',
        email: 'bot',
        display_name: 'bot',
        status: 'active',
        kind: 'service',
      },
    ]
    expect(candidates(users, ['b'])).toEqual([
      { id: 'a', title: 'Ada' },
      { id: 'b', title: 'b@x' },
    ])
  })
})
