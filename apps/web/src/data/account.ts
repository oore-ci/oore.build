// The signed-in person's own page: who they are and what reaches them.
import type {
  NotificationPreferences,
  PersonalBuildEvents,
  User,
} from '@oore/client/models'
import { userRole } from './users'

export const BUILD_EVENTS: Array<{ id: PersonalBuildEvents; title: string }> = [
  { id: 'off', title: 'Never' },
  { id: 'failed', title: 'When they fail' },
  { id: 'all', title: 'When they finish' },
]

export function buildEvents(id: string): PersonalBuildEvents | undefined {
  return BUILD_EVENTS.find((choice) => choice.id === id)?.id
}

export function personName(user: Pick<User, 'display_name' | 'email'>): string {
  return user.display_name?.trim() || user.email
}

/** "alex@example.com · Owner", without the email when it is the title. */
export function accountLine(
  user: Pick<User, 'display_name' | 'email' | 'role'>,
): string {
  const role = userRole(user)
  return personName(user) === user.email ? role : `${user.email} · ${role}`
}

/** The whole set is sent on every change; this is one choice changed. */
export function withChoice(
  preferences: NotificationPreferences,
  change: Partial<NotificationPreferences>,
): NotificationPreferences {
  return { ...preferences, ...change }
}
