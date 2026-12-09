// Where the app opens: the sign-in pages for someone signed out, and the
// page asked for otherwise. Every page load runs this, so it is kept apart
// from the rest of signing in.

export function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  )
}

/**
 * Signing in and first setup. These pages stand alone, without the
 * sidebar, and are never where a sign-in leads.
 */
const SIGN_IN_PATHS = ['/login', '/auth', '/setup']

export function standsAlone(pathname: string): boolean {
  return SIGN_IN_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  )
}

/**
 * Where the app should open instead of the address it was given: the
 * sign-in page for someone signed out, and away from it for someone signed
 * in. Nothing when the address is fine.
 */
export function openingAddress(
  url: Pick<URL, 'pathname' | 'search' | 'hash' | 'origin'>,
  signedIn: boolean,
): string | undefined {
  if (!signedIn) {
    return standsAlone(url.pathname)
      ? undefined
      : signInHref(`${url.pathname}${url.search}${url.hash}`, url.origin)
  }
  if (url.pathname !== '/login') return undefined
  const back = new URLSearchParams(url.search).get('redirect')
  return safeRedirect(back, url.origin) ?? '/'
}

/**
 * `value` as a path of this app that is safe to open after sign-in. Another
 * site, a protocol-relative address and the sign-in pages are refused.
 */
export function safeRedirect(
  value: string | null | undefined,
  origin: string,
): string | undefined {
  if (!value?.startsWith('/')) return undefined
  if (value.startsWith('//') || value.startsWith('/\\')) return undefined
  if (!URL.canParse(value, origin)) return undefined
  const url = new URL(value, origin)
  if (url.origin !== new URL(origin).origin) return undefined
  if (standsAlone(url.pathname)) return undefined
  const path = `${url.pathname}${url.search}${url.hash}`
  return path === '/' ? undefined : path
}

/** The sign-in page's address that comes back to `path` afterwards. */
export function signInHref(path: string, origin: string): string {
  const back = safeRedirect(path, origin)
  return back ? `/login?redirect=${encodeURIComponent(back)}` : '/login'
}

// Pages that moved since the React app. The old addresses are in bookmarks,
// in messages Oore sent, and in what the daemon answers after GitHub or
// GitLab says yes, so they keep opening.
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
