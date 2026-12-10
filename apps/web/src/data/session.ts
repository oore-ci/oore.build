// Who is signed in, and to which Oore. Reads the browser storage keys the
// React app writes, so both apps share one sign-in on the same origin.
import type { UserRole } from '@oore/client/models'
import { createSignal } from 'solid-js'
import * as v from 'valibot'

export interface Instance {
  id: string
  label: string
  baseUrl: string
}

export interface Session {
  instance: Instance
  /** Absent while signed out. */
  token?: string
  /**
   * The role the daemon gave at sign-in. It decides what the interface asks
   * for; the daemon enforces the policy on every request.
   */
  role?: UserRole
}

export const INSTANCES_KEY = 'oore_instances'
export const tokenKey = (instanceId: string) => `oore_auth_token_${instanceId}`
export const expiresKey = (instanceId: string) =>
  `oore_auth_expires_${instanceId}`
export const userKey = (instanceId: string) => `oore_auth_user_${instanceId}`
export const lastWayKey = (instanceId: string) =>
  `oore_auth_last_method_${instanceId}`
export const lastAtKey = (instanceId: string) =>
  `oore_auth_last_at_${instanceId}`

// The React app keeps more on each entry; what is not read here is kept.
const instancesSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.looseObject({
    state: v.looseObject({
      activeInstanceId: v.nullish(v.string()),
      instances: v.record(
        v.string(),
        v.looseObject({ id: v.string(), label: v.string(), url: v.string() }),
      ),
    }),
  }),
)

const roles = [
  'owner',
  'admin',
  'developer',
  'qa_viewer',
] satisfies Array<UserRole>

const userSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({ role: v.picklist(roles) }),
)

/** The Oore that served this page, for when no other was ever added. */
function sameOrigin(): Instance {
  return { id: 'local', label: location.host, baseUrl: location.origin }
}

/** What the browser keeps about the Oores it was pointed at. */
export function stored() {
  const found = v.safeParse(
    instancesSchema,
    localStorage.getItem(INSTANCES_KEY),
  )
  return found.success ? found.output : undefined
}

export function instanceOf(saved: { id: string; label: string; url: string }) {
  const url = saved.url.trim().replace(/\/+$/, '')
  return {
    id: saved.id,
    label: saved.label,
    baseUrl: !url || url === 'local' ? location.origin : url,
  }
}

function readInstance(): Instance {
  const state = stored()?.state
  const active = state?.activeInstanceId
    ? state.instances[state.activeInstanceId]
    : undefined
  return active ? instanceOf(active) : sameOrigin()
}

function readToken(instanceId: string): string | undefined {
  const token = localStorage.getItem(tokenKey(instanceId))
  const expiresAt = Number(localStorage.getItem(expiresKey(instanceId)))
  if (!token || !Number.isFinite(expiresAt)) return undefined
  return expiresAt * 1000 > Date.now() ? token : undefined
}

function readRole(instanceId: string): UserRole | undefined {
  const stored = v.safeParse(
    userSchema,
    localStorage.getItem(userKey(instanceId)),
  )
  return stored.success ? stored.output.role : undefined
}

function read(): Session {
  try {
    const instance = readInstance()
    const token = readToken(instance.id)
    if (!token) return { instance }
    return { instance, token, role: readRole(instance.id) }
  } catch {
    // Storage is blocked: carry on signed out, against this origin.
    return { instance: sameOrigin() }
  }
}

const [session, setSession] = createSignal<Session>(read())

export { session }

/** A session that storage could not keep: it lasts until the page closes. */
export function holdSession(next: Session): void {
  setSession(next)
}

/**
 * Reads storage again: at boot, after demo mode has seeded it, and after a
 * sign-in or another Oore was written there. Returns what it read: the
 * signal itself changes only once the page has caught up.
 */
export function restoreSession(): Session {
  const next = read()
  setSession(next)
  return next
}

/** Drops what is kept for a sign-in to that Oore. */
export function forgetSession(instanceId: string): void {
  try {
    localStorage.removeItem(tokenKey(instanceId))
    localStorage.removeItem(expiresKey(instanceId))
    localStorage.removeItem(userKey(instanceId))
  } catch {
    // Storage is blocked: there was nothing kept to forget.
  }
}

/** Ends the session that used `token`. A newer session is left alone. */
export function endSession(token: string): void {
  const now = session()
  if (now.token !== token) return
  forgetSession(now.instance.id)
  setSession({ instance: now.instance })
}
