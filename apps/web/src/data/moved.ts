// Pages that moved since the React app. The old addresses are in bookmarks,
// in messages Oore sent, and in what the daemon answers after GitHub or
// GitLab says yes, so they keep opening. No page lives at an old address,
// so the not-found page asks here, and the table stays out of what every
// page downloads first.
const MOVED = [
  ['/projects', '/apps'],
  ['/settings/integrations', '/settings/sources'],
  ['/settings/store-credentials', '/settings/secrets'],
  ['/settings/retention', '/settings/artifacts'],
  ['/settings/preferences', '/settings/general'],
  ['/account/notifications', '/account'],
] as const

/** The new path of a page that moved, or nothing when it did not. */
export function movedPath(pathname: string): string | undefined {
  if (pathname === '/settings' || pathname === '/settings/') {
    return '/settings/general'
  }
  for (const [from, to] of MOVED) {
    if (pathname === from) return to
    if (pathname.startsWith(`${from}/`)) {
      // Adding a pipeline was a page; it is a sheet on the app now.
      return `${to}${pathname.slice(from.length)}`.replace(
        /\/pipelines\/new$/,
        '',
      )
    }
  }
  return undefined
}
