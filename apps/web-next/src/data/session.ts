// Who is signed in, and to which Oore. Reads the browser storage keys the
// React app writes, so both apps share one sign-in on the same origin.
import type { AuthenticatedUser, UserRole } from '@oore/client/models'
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

const INSTANCES_KEY = 'oore_instances'
const tokenKey = (instanceId: string) => `oore_auth_token_${instanceId}`
const expiresKey = (instanceId: string) => `oore_auth_expires_${instanceId}`
const userKey = (instanceId: string) => `oore_auth_user_${instanceId}`
const lastWayKey = (instanceId: string) => `oore_auth_last_method_${instanceId}`
const lastAtKey = (instanceId: string) => `oore_auth_last_at_${instanceId}`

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

function stored() {
  const found = v.safeParse(
    instancesSchema,
    localStorage.getItem(INSTANCES_KEY),
  )
  return found.success ? found.output : undefined
}

function instanceOf(saved: { id: string; label: string; url: string }) {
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

/** Points the app at another saved Oore, or at a new one by its address. */
export function chooseInstance(
  target: { id: string } | { baseUrl: string },
): void {
  const before = stored()
  const instances = { ...before?.state.instances }
  let id = 'id' in target ? target.id : undefined
  if ('baseUrl' in target) {
    const url = target.baseUrl.trim().replace(/\/+$/, '')
    id = Object.values(instances).find((saved) => saved.url === url)?.id
    if (!id) {
      id = crypto.randomUUID()
      instances[id] = { id, label: new URL(url).host, url, addedAt: Date.now() }
    }
  }
  if (!id || !instances[id]) return
  localStorage.setItem(
    INSTANCES_KEY,
    JSON.stringify({
      version: 0,
      ...before,
      state: { ...before?.state, instances, activeInstanceId: id },
    }),
  )
  setSession(read())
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

/** Reads storage again. Called once at boot, after demo mode has seeded it. */
export function restoreSession(): void {
  setSession(read())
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
  setSession({ instance, token: answer.session_token, role })
  return true
}

function forget(instanceId: string): void {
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
  forget(now.instance.id)
  setSession({ instance: now.instance })
}

/**
 * Signing out on purpose: the page is loaded afresh on the sign-in page, so
 * nothing the person saw stays in memory.
 */
export function leaveSession(): void {
  forget(session().instance.id)
  location.replace('/login')
}
