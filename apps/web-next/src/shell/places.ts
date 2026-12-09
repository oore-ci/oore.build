// Every place the sidebar and the search can take you. A place appears here
// in the same change that adds its screen, so no link leads to nothing.
import type { UserRole } from '@oore/client/models'

export interface Place {
  title: string
  href: string
}

export const places: Array<Place> = [
  { title: 'Home', href: '/' },
  { title: 'Apps', href: '/apps' },
  { title: 'Builds', href: '/builds' },
  { title: 'Insights', href: '/insights' },
  { title: 'Approvals', href: '/approvals' },
  ...(import.meta.env.DEV ? [{ title: 'Kit', href: '/kit' }] : []),
]

/** Who a settings page is for: people who run builds, or who run Oore. */
type Audience = 'operators' | 'admins'

const SETTINGS: Array<Place & { for: Audience }> = [
  { title: 'General', href: '/settings/general', for: 'admins' },
  { title: 'Audit log', href: '/settings/audit-log', for: 'admins' },
  { title: 'Runners', href: '/settings/runners', for: 'operators' },
  { title: 'API tokens', href: '/settings/api-tokens', for: 'operators' },
  { title: 'Notifications', href: '/settings/notifications', for: 'admins' },
  { title: 'Secrets and keys', href: '/settings/secrets', for: 'admins' },
  { title: 'Sources', href: '/settings/sources', for: 'admins' },
  { title: 'Storage', href: '/settings/artifacts', for: 'admins' },
  { title: 'Tester groups', href: '/settings/testers', for: 'admins' },
  { title: 'Users', href: '/settings/users', for: 'admins' },
]

/**
 * Settings pages sit in the sidebar, each one click away; there is no page
 * in between. A role sees the ones it may open.
 */
export function settingsFor(role: UserRole | undefined): Array<Place> {
  const admin = role === 'owner' || role === 'admin'
  const operator = admin || role === 'developer'
  return SETTINGS.filter((place) =>
    place.for === 'admins' ? admin : operator,
  ).map(({ title, href }) => ({ title, href }))
}
