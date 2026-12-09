// Giving a device or a chat app a token of your own: what it may be given,
// and what is sent when you approve.
import type {
  ApproveDeviceLoginRequest,
  DeviceLoginStatus,
  TokenAbility,
} from '@oore/client/models'
import { ABILITIES, abilityTitle, EXPIRIES } from './tokens'

const DAY = 86_400
const CODE_LENGTH = 8

/** A token given away always ends. */
export const GRANT_EXPIRIES = EXPIRIES.filter(({ id }) => id !== 'never')

/**
 * Ticked for the person when asked for. What changes store releases or
 * settings is always their own tick.
 */
const OFFERED: ReadonlyArray<TokenAbility> = [
  'read',
  'build',
  'release_operate',
]
const USUAL: ReadonlyArray<TokenAbility> = ['read', 'build']

export interface GrantEdit {
  abilities: Array<string>
  /** Abilities that wait for a person before each call. */
  asks: Array<string>
  /** Apps the token is kept to. None means every app you reach. */
  apps: Array<string>
  expiry: string
}

export function newGrant(
  available: ReadonlyArray<TokenAbility>,
  asked: ReadonlyArray<TokenAbility> = [],
): GrantEdit {
  const ticked = (asked.length > 0 ? asked : USUAL).filter(
    (ability) => OFFERED.includes(ability) && available.includes(ability),
  )
  return {
    abilities: ticked.length > 0 ? ticked : ['read'],
    asks: [],
    apps: [],
    expiry: '90',
  }
}

/** The abilities this person may give, in the order tokens list them. */
export function grantChoices(available: ReadonlyArray<TokenAbility>) {
  return ABILITIES.filter(({ id }) => available.includes(id))
}

/** "Read, Build": what the app asked for, for the person to check. */
export function askedFor(asked: ReadonlyArray<TokenAbility>): string {
  return asked.map(abilityTitle).join(', ')
}

export function grantBody(
  edit: GrantEdit,
  available: ReadonlyArray<TokenAbility>,
  nowSeconds: number,
): ApproveDeviceLoginRequest {
  const held = grantChoices(available)
    .map(({ id }) => id)
    .filter((id) => edit.abilities.includes(id))
  return {
    abilities: held,
    // Only an ability the token holds can ask first.
    approval_abilities: held.filter(
      (id) => id !== 'read' && edit.asks.includes(id),
    ),
    project_ids: edit.apps,
    expires_at: nowSeconds + Number(edit.expiry) * DAY,
  }
}

/** `bcdf ghjk` as the device shows it: `BCDF-GHJK`. */
export function deviceCode(typed: string): string {
  const letters = typed.replace(/[^a-z]/gi, '').toUpperCase()
  return letters.length > 4
    ? `${letters.slice(0, 4)}-${letters.slice(4, CODE_LENGTH)}`
    : letters
}

export function isDeviceCode(code: string): boolean {
  return code.replace('-', '').length === CODE_LENGTH
}

export type Outcome = 'given' | 'denied' | 'expired'

/** How a request ended, or nothing while it still waits. */
export function outcome(status: DeviceLoginStatus): Outcome | undefined {
  if (status === 'pending') return undefined
  if (status === 'approved' || status === 'consumed') return 'given'
  return status === 'expired' ? 'expired' : 'denied'
}

const LOCAL = ['localhost', '127.0.0.1', '[::1]']

/**
 * Whether the browser may be sent to `target`: HTTPS, or HTTP on this
 * computer. The daemon only answers such addresses; this is a second check
 * before leaving Oore.
 */
export function safeReturn(target: string): boolean {
  if (!URL.canParse(target)) return false
  const url = new URL(target)
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && LOCAL.includes(url.hostname)
}
