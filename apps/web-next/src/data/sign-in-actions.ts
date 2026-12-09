// Signing in and out of the Oore in use.
import {
  localLogin,
  logout,
  oidcCallback,
  oidcStart,
  setupOidcVerify,
  trustedProxyLogin,
} from '@oore/client/operations'
import { cache } from './cache'
import { client } from './client'
import { queryHasTag } from './live-events'
import { session } from './session'
import { leaveSession, startSession, type SignedIn } from './session-edit'
import { callbackCheck, safeRedirect, type Way } from './sign-in'

// The React app keeps the round trip under the same names.
const STATE = 'oore_oidc_state'
const FLOW = 'oore_oidc_flow'
const INSTANCE = 'oore_oidc_instance'
const BACK = 'oore_auth_redirect'

const SETUP = new Set(['Setup'])

const UNNAMED = 'Oore did not say who signed in'

function keep(answer: SignedIn, way: Exclude<Way, 'elsewhere'>): void {
  // Another person's answers must not show for a moment.
  cache.clear()
  if (!startSession(answer, way)) throw new Error(UNNAMED)
}

/**
 * Signs in the way this Oore asks for. Resolves `false` when the browser is
 * leaving for the identity provider and the page should keep waiting.
 */
export async function signIn(
  way: Exclude<Way, 'elsewhere'>,
  given: { email?: string; recovery?: string; back?: string },
): Promise<boolean> {
  if (way === 'local' || way === 'recovery') {
    const answer = await localLogin({
      client: client(),
      body:
        way === 'local'
          ? { email: given.email?.trim() || undefined }
          : { recovery_capability: given.recovery },
    })
    keep(answer, way)
    return true
  }
  if (way === 'trusted_proxy') {
    keep(await trustedProxyLogin({ client: client() }), way)
    return true
  }
  const started = await oidcStart({
    client: client(),
    query: { redirect_uri: `${location.origin}/auth/callback` },
  })
  sessionStorage.setItem(STATE, started.state)
  sessionStorage.setItem(INSTANCE, session().instance.id)
  sessionStorage.setItem(FLOW, 'auth')
  if (given.back) sessionStorage.setItem(BACK, given.back)
  else sessionStorage.removeItem(BACK)
  location.assign(started.authorization_url)
  return false
}

/**
 * Finishes the round trip to the identity provider. Resolves the path to
 * open next; rejects with a sentence when the round trip cannot be trusted.
 */
export async function finishSignIn(search: string): Promise<string> {
  const checked = callbackCheck(
    new URLSearchParams(search),
    sessionStorage.getItem(STATE),
  )
  const flow = sessionStorage.getItem(FLOW)
  const back = sessionStorage.getItem(BACK)
  for (const key of [STATE, FLOW, INSTANCE, BACK])
    sessionStorage.removeItem(key)
  if ('refused' in checked) throw new Error(checked.refused)
  if (flow === 'setup_owner') {
    await setupOidcVerify({ client: client(), body: checked })
    // Setup has moved on: what was heard before must not show first.
    cache.removeQueries({ predicate: (query) => queryHasTag(query, SETUP) })
    return '/setup'
  }
  keep(await oidcCallback({ client: client(), body: checked }), 'oidc')
  return safeRedirect(back, location.origin) ?? '/'
}

/** The round trip under way proves the owner during first setup. */
export function returningToSetup(): boolean {
  return sessionStorage.getItem(FLOW) === 'setup_owner'
}

/** Signs out here even when the daemon cannot be told. */
export async function signOut(): Promise<void> {
  if (session().token) {
    try {
      await logout({ client: client() })
    } catch {
      // The token is forgotten below either way.
    }
  }
  leaveSession()
}
