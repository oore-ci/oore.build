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

const INSTANCES_KEY = 'oore_instances'
const tokenKey = (instanceId: string) => `oore_auth_token_${instanceId}`
const expiresKey = (instanceId: string) => `oore_auth_expires_${instanceId}`
const userKey = (instanceId: string) => `oore_auth_user_${instanceId}`

const instancesSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    state: v.object({
      activeInstanceId: v.nullish(v.string()),
      instances: v.record(
        v.string(),
        v.object({ id: v.string(), label: v.string(), url: v.string() }),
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

function readInstance(): Instance {
  const stored = v.safeParse(
    instancesSchema,
    localStorage.getItem(INSTANCES_KEY),
  )
  if (!stored.success) return sameOrigin()
  const { activeInstanceId, instances } = stored.output.state
  const active = activeInstanceId ? instances[activeInstanceId] : undefined
  if (!active) return sameOrigin()
  const url = active.url.trim()
  return {
    id: active.id,
    label: active.label,
    baseUrl: !url || url === 'local' ? location.origin : url,
  }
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

/** Ends the session that used `token`. A newer session is left alone. */
export function endSession(token: string): void {
  const now = session()
  if (now.token !== token) return
  try {
    localStorage.removeItem(tokenKey(now.instance.id))
    localStorage.removeItem(expiresKey(now.instance.id))
    localStorage.removeItem(userKey(now.instance.id))
  } catch {
    // Storage is blocked: the session in memory still ends below.
  }
  setSession({ instance: now.instance })
}
