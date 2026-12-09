// How someone signs in to the Oore in use. Pure rules; the requests are in
// `sign-in-actions.ts`.
import type { SetupStatus } from '@oore/client/models'
import { refusal, refusalCode } from './refusal'

/** `elsewhere`: a local-only Oore opened from another machine. */
export type Way = 'oidc' | 'local' | 'recovery' | 'trusted_proxy' | 'elsewhere'

export function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  )
}

/**
 * A local-only Oore signs people in only on its own Mac. Anywhere else, a
 * recovery link wins over the method the Oore is set to.
 */
export function signInWay(
  status: Pick<SetupStatus, 'runtime_mode' | 'remote_auth_mode'>,
  recovery: boolean,
  loopback: boolean,
): Way {
  if (status.runtime_mode === 'local') return loopback ? 'local' : 'elsewhere'
  if (recovery) return 'recovery'
  return status.remote_auth_mode === 'trusted_proxy' ? 'trusted_proxy' : 'oidc'
}

export function wayVerb(way: Way): string {
  if (way === 'recovery') return 'Recover access'
  return way === 'trusted_proxy' ? 'Continue' : 'Sign in'
}

export const ELSEWHERE = 'Local only. Sign in on the Mac that runs Oore.'

/** The single-use token `oore recovery` puts after the `#` of its link. */
export function recoveryFrom(hash: string): string | undefined {
  const value = new URLSearchParams(hash.replace(/^#/, '')).get('recovery')
  return value && /^oore_recovery_[0-9a-f]{64}$/.test(value) ? value : undefined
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

const RECOVERY_SPENT =
  'This recovery link no longer works. Run oore recovery again.'

const SAID = new Map([
  ['local_recovery_capability_required', RECOVERY_SPENT],
  ['local_recovery_capability_invalid', RECOVERY_SPENT],
  ['local_recovery_account_mismatch', RECOVERY_SPENT],
  ['local_login_loopback_required', ELSEWHERE],
  ['mode_restricted', 'This sign-in method is off for this Oore.'],
  [
    'trusted_proxy_peer_not_allowed',
    'This request did not come through the trusted proxy.',
  ],
  ['trusted_proxy_identity_missing', 'The proxy sent no identity header.'],
  [
    'trusted_proxy_identity_invalid',
    'The proxy identity header is not an email address.',
  ],
])

/** Why a sign-in was refused, short where the code is a known one. */
export function signInRefusal(cause: unknown): string {
  const known = SAID.get(refusalCode(cause) ?? '')
  return known ?? refusal(cause, 'Could not sign in')
}

/**
 * The address someone typed for their Oore, as an origin. A bare host gets
 * https, except a loopback one, which a browser reaches over http.
 */
export function addressOf(typed: string): string | undefined {
  const text = typed.trim()
  if (!text) return undefined
  const host = text.replace(/^[a-z]+:\/\//i, '').split(/[/:]/)[0] ?? ''
  const withScheme = /^[a-z]+:\/\//i.test(text)
    ? text
    : `${isLoopback(host) ? 'http' : 'https'}://${text}`
  if (!URL.canParse(withScheme)) return undefined
  const url = new URL(withScheme)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  return url.hostname.includes('.') || isLoopback(url.hostname)
    ? url.origin
    : undefined
}

/**
 * What the identity provider sent back, checked against the state kept
 * before leaving. A sentence when the round trip cannot be trusted.
 */
export function callbackCheck(
  params: URLSearchParams,
  keptState: string | null,
): { code: string; state: string } | { refused: string } {
  const said = params.get('error_description') ?? params.get('error')
  if (said) return { refused: `The identity provider refused: ${said}` }
  const code = params.get('code')
  const state = params.get('state')
  if (!code || !state || !keptState || state !== keptState) {
    return { refused: 'This sign-in went stale. Start again.' }
  }
  return { code, state }
}
