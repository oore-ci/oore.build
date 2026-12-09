// Every place the sidebar and the search can take you. A place appears here
// in the same change that adds its screen, so no link leads to nothing.
import type { UserRole } from '@oore/client/models'
import { isTester } from '../data/permissions'

export interface Place {
  title: string
  href: string
}

const PLACES: Array<Place & { team?: boolean }> = [
  { title: 'Home', href: '/' },
  { title: 'Apps', href: '/apps' },
  { title: 'Builds', href: '/builds' },
  { title: 'Insights', href: '/insights', team: true },
  { title: 'Approvals', href: '/approvals', team: true },
  ...(import.meta.env.DEV ? [{ title: 'Kit', href: '/kit', team: true }] : []),
]

/** A tester installs builds; how the team is doing is not their page. */
export function placesFor(role: UserRole | undefined): Array<Place> {
  return PLACES.filter((place) => !place.team || !isTester(role)).map(
    ({ title, href }) => ({ title, href }),
  )
}

/**
 * Who a settings page is for: people who run builds, who run Oore, or who
 * own it.
 */
type Audience = 'operators' | 'admins' | 'owners'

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
  { title: 'Updates', href: '/settings/updates', for: 'owners' },
  { title: 'Users', href: '/settings/users', for: 'admins' },
]

/**
 * Settings pages sit in the sidebar, each one click away; there is no page
 * in between. A role sees the ones it may open.
 */
export function settingsFor(role: UserRole | undefined): Array<Place> {
  const admin = role === 'owner' || role === 'admin'
  const operator = admin || role === 'developer'
  const sees = { operators: operator, admins: admin, owners: role === 'owner' }
  return SETTINGS.filter((place) => sees[place.for]).map(({ title, href }) => ({
    title,
    href,
  }))
}
