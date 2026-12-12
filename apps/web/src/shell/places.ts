// Every place the sidebar and the search can take you. A place appears here
// in the same change that adds its screen, so no link leads to nothing.
import type { UserRole } from '@oore/client/models'
import { isTester } from '../data/permissions'

export interface Place {
  title: string
  href: string
}

const PLACES: Array<{ place: Place; team?: boolean }> = [
  { place: { title: 'Home', href: '/' } },
  { place: { title: 'Apps', href: '/apps' } },
  { place: { title: 'Builds', href: '/builds' } },
  { place: { title: 'Insights', href: '/insights' }, team: true },
  { place: { title: 'Approvals', href: '/approvals' }, team: true },
  ...(import.meta.env.DEV
    ? [{ place: { title: 'Kit', href: '/kit' }, team: true }]
    : []),
]

/** A tester installs builds; how the team is doing is not their page. */
export function placesFor(role: UserRole | undefined): Array<Place> {
  return PLACES.filter((entry) => !entry.team || !isTester(role)).map(
    (entry) => entry.place,
  )
}

/**
 * Who a settings page is for: people who run builds, who run Oore, or who
 * own it.
 */
type Audience = 'operators' | 'admins' | 'owners'

const SETTINGS: Array<{ place: Place; for: Audience }> = [
  { place: { title: 'General', href: '/settings/general' }, for: 'admins' },
  { place: { title: 'Audit log', href: '/settings/audit-log' }, for: 'admins' },
  {
    place: { title: 'Runners', href: '/settings/runners' },
    for: 'operators',
  },
  {
    place: { title: 'API tokens', href: '/settings/api-tokens' },
    for: 'operators',
  },
  {
    place: { title: 'Notifications', href: '/settings/notifications' },
    for: 'admins',
  },
  {
    place: { title: 'Secrets and keys', href: '/settings/secrets' },
    for: 'admins',
  },
  { place: { title: 'Sources', href: '/settings/sources' }, for: 'admins' },
  { place: { title: 'Storage', href: '/settings/artifacts' }, for: 'admins' },
  {
    place: { title: 'Tester groups', href: '/settings/testers' },
    for: 'admins',
  },
  { place: { title: 'Updates', href: '/settings/updates' }, for: 'owners' },
  { place: { title: 'Users', href: '/settings/users' }, for: 'admins' },
]

/**
 * Settings pages sit in the sidebar, each one click away; there is no page
 * in between. A role sees the ones it may open.
 */
export function settingsFor(role: UserRole | undefined): Array<Place> {
  const admin = role === 'owner' || role === 'admin'
  const operator = admin || role === 'developer'
  const sees = { operators: operator, admins: admin, owners: role === 'owner' }
  return SETTINGS.filter((entry) => sees[entry.for]).map((entry) => entry.place)
}
