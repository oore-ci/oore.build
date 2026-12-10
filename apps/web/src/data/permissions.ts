// What a role may do, mirroring crates/oored/rbac_policy.csv. It decides
// what the interface offers and asks for; the daemon enforces the policy.
import type { ProjectRole, UserRole } from '@oore/client/models'

export type Permission =
  | 'api_tokens:write'
  | 'builds:read'
  | 'builds:write'
  | 'integrations:write'
  | 'projects:write'
  | 'runners:read'
  | 'runners:write'

const DEVELOPER: ReadonlySet<Permission> = new Set([
  'api_tokens:write',
  'builds:read',
  'builds:write',
  'runners:read',
])

const VIEWER: ReadonlySet<Permission> = new Set(['builds:read'])

export function can(role: UserRole | undefined, permission: Permission) {
  switch (role) {
    case 'owner':
    case 'admin':
      return true
    case 'developer':
      return DEVELOPER.has(permission)
    case 'qa_viewer':
      return VIEWER.has(permission)
    case undefined:
      return false
  }
}

/** Owners and admins see every app's signing library. */
export function seesEveryApp(role: UserRole | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

/** Everyone in an app but its viewers starts builds and edits pipelines. */
export function buildsIn(role: ProjectRole): boolean {
  return role !== 'viewer'
}

/** Maintainers change the app itself: its name, stores and members. */
export function manages(role: ProjectRole): boolean {
  return role === 'maintainer'
}

/** A tester is here to install builds and say what they found. */
export function isTester(role: UserRole | undefined): boolean {
  return role === 'qa_viewer'
}
