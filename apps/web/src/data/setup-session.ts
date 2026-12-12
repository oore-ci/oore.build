// The short session a setup token buys. It lives in this tab only, under
// the names the React app uses.
import { createSignal } from 'solid-js'
import { session } from './session'

export interface SetupSession {
  token: string
  /** Seconds since 1970, when the daemon said. */
  expiresAt?: number
}

const tokenKey = (instanceId = session().instance.id) =>
  `oore_setup_session_${instanceId}`
const expiresKey = (instanceId = session().instance.id) =>
  `oore_setup_session_expires_${instanceId}`

function read(instanceId = session().instance.id): SetupSession | undefined {
  const token = sessionStorage.getItem(tokenKey(instanceId))
  if (!token) return undefined
  const expiresAt = Number(sessionStorage.getItem(expiresKey(instanceId)))
  if (!Number.isFinite(expiresAt) || expiresAt === 0) return { token }
  return expiresAt * 1000 > Date.now() ? { token, expiresAt } : undefined
}

const [held, setHeld] = createSignal(read())

export const setupSession = held

export function keepSetupSession(next: SetupSession): void {
  sessionStorage.setItem(tokenKey(), next.token)
  if (next.expiresAt) {
    sessionStorage.setItem(expiresKey(), String(next.expiresAt))
  } else sessionStorage.removeItem(expiresKey())
  setHeld(next)
}

/** Most setup answers push the session's end out. */
export function extendSetupSession(expiresAt: number | null | undefined): void {
  const now = held()
  if (now && expiresAt) keepSetupSession({ token: now.token, expiresAt })
}

export function forgetSetupSession(): void {
  sessionStorage.removeItem(tokenKey())
  sessionStorage.removeItem(expiresKey())
  setHeld(undefined)
}

/** After the browser was pointed at another Oore. */
export function rereadSetupSession(instanceId?: string): void {
  setHeld(read(instanceId))
}

/** The longest wait a browser timer can hold. */
const MOST_TIMER_MS = 2_147_483_647

/**
 * Forgets the session at the moment the daemon will. Returns how to call
 * that off.
 */
export function endSetupSessionAt(
  expiresAt: number,
  ended: () => void,
): (() => void) | undefined {
  const wait = expiresAt * 1000 - Date.now()
  if (wait > MOST_TIMER_MS) return undefined
  const timer = setTimeout(() => {
    forgetSetupSession()
    ended()
  }, wait)
  return () => clearTimeout(timer)
}
