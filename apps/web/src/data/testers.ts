// Tester groups: the people a build is sent to in one go.
import type {
  TesterGroup,
  TesterGroupMember,
  TesterGroupRequest,
  User,
} from '@oore/client/models'

export interface GroupEdit {
  /** The group being changed; absent for a new one. */
  id?: string
  name: string
  members: Array<string>
}

export function newGroup(): GroupEdit {
  return { name: '', members: [] }
}

export function editGroup(group: TesterGroup): GroupEdit {
  return {
    id: group.id,
    name: group.name,
    members: group.members.map((member) => member.user_id),
  }
}

export function groupBody(edit: GroupEdit): TesterGroupRequest {
  return { name: edit.name.trim(), member_user_ids: edit.members }
}

function memberName(member: TesterGroupMember): string {
  return member.name || member.email
}

/** "Priya, Sam and 3 more": who is in a group, in one line. */
export function memberLine(group: Pick<TesterGroup, 'members'>): string {
  const SHOWN = 4
  const names = group.members.map(memberName)
  if (names.length <= SHOWN) return names.join(', ')
  return `${names.slice(0, SHOWN).join(', ')} and ${names.length - SHOWN} more`
}

export function memberCount(group: Pick<TesterGroup, 'members'>): string {
  const count = group.members.length
  if (count === 0) return 'No one yet'
  return count === 1 ? '1 person' : `${count} people`
}

/**
 * Who can be put in a group: active people, plus anyone already in it so
 * saving a group never drops a member silently.
 */
export function candidates(
  users: ReadonlyArray<
    Pick<User, 'id' | 'email' | 'display_name' | 'status' | 'kind'>
  >,
  chosen: ReadonlyArray<string>,
) {
  return users
    .filter(
      (user) =>
        chosen.includes(user.id) ||
        (user.status === 'active' && user.kind !== 'service'),
    )
    .map((user) => ({ id: user.id, title: user.display_name || user.email }))
}
