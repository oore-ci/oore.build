// Changing who is signed in, and to which Oore. Only the sign-in pages do
// this, so it stays out of what every page downloads first.
import type { AuthenticatedUser } from '@oore/client/models'
import {
  expiresKey,
  forgetSession,
  holdSession,
  instanceOf,
  INSTANCES_KEY,
  lastAtKey,
  lastWayKey,
  restoreSession,
  session,
  stored,
  tokenKey,
  userKey,
  type Instance,
  type Session,
} from './session'

/** Every Oore this browser has been pointed at, the one in use first. */
export function savedInstances(): Array<Instance> {
  try {
    const active = session().instance.id
    return Object.values(stored()?.state.instances ?? {})
      .map(instanceOf)
      .sort((a, b) => Number(b.id === active) - Number(a.id === active))
  } catch {
    return []
  }
}

/** Remembers which Oore is in use; says whether there is such an Oore. */
function saveChoice(target: { id: string } | { baseUrl: string }): boolean {
  const before = stored()
  const instances = { ...before?.state.instances }
  // The Oore this page is served from is in use without being saved. It
  // is kept, so there is a way back to it.
  const now = session().instance
  instances[now.id] ??= {
    id: now.id,
    label: now.label,
    url: now.id === 'local' ? 'local' : now.baseUrl,
    addedAt: Date.now(),
  }
  let id = 'id' in target ? target.id : undefined
  if ('baseUrl' in target) {
    const url = target.baseUrl.trim().replace(/\/+$/, '')
    id = Object.values(instances).find((saved) => saved.url === url)?.id
    if (!id) {
      id = crypto.randomUUID()
      instances[id] = { id, label: new URL(url).host, url, addedAt: Date.now() }
    }
  }
  if (!id || !instances[id]) return false
  localStorage.setItem(
    INSTANCES_KEY,
    JSON.stringify({
      version: 0,
      ...before,
      state: { ...before?.state, instances, activeInstanceId: id },
    }),
  )
  return true
}

/**
 * Points the app at another saved Oore, or at a new one by its address, and
 * returns the restored session when that Oore exists.
 */
export function selectInstance(
  target: { id: string } | { baseUrl: string },
): Session | undefined {
  return saveChoice(target) ? restoreSession() : undefined
}

/**
 * Points the app at another saved Oore, or at a new one by its address.
 * Says whether this browser is still signed in to it.
 */
export function chooseInstance(
  target: { id: string } | { baseUrl: string },
): boolean {
  return selectInstance(target)?.token !== undefined
}

/**
 * The same choice made by someone signed in: the page is loaded afresh, so
 * nothing of the Oore they leave stays in memory.
 */
export function switchInstance(
  target: { id: string } | { baseUrl: string },
): void {
  if (saveChoice(target)) location.replace('/')
}

export type SignInWay = 'oidc' | 'local' | 'recovery' | 'trusted_proxy'

/** What the daemon answers a sign-in with. */
export interface SignedIn {
  session_token: string
  expires_at: number
  user: AuthenticatedUser
}

/**
 * Keeps a sign-in for the Oore in use. False when the daemon did not say
 * who signed in; nothing is kept then.
 */
export function startSession(answer: SignedIn, way: SignInWay): boolean {
  const { email, oidc_subject, role, user_id, avatar_url } = answer.user
  if (!user_id || !role) return false
  const { instance } = session()
  try {
    localStorage.setItem(tokenKey(instance.id), answer.session_token)
    localStorage.setItem(expiresKey(instance.id), String(answer.expires_at))
    // JSON leaves out a picture that is not there.
    localStorage.setItem(
      userKey(instance.id),
      JSON.stringify({
        email,
        oidc_subject,
        user_id,
        role,
        avatar_url: avatar_url ?? undefined,
      }),
    )
    localStorage.setItem(lastWayKey(instance.id), way)
    localStorage.setItem(
      lastAtKey(instance.id),
      String(Math.floor(Date.now() / 1000)),
    )
  } catch {
    // Storage is blocked: the session lives until the page is closed.
  }
  const restored = restoreSession()
  // Storage is blocked when nothing was read back.
  if (restored.token !== answer.session_token) {
    holdSession({ instance, token: answer.session_token, role })
  }
  return true
}

/**
 * Signing out on purpose: the page is loaded afresh on the sign-in page, so
 * nothing the person saw stays in memory.
 */
export function leaveSession(): void {
  forgetSession(session().instance.id)
  location.replace('/login')
}
