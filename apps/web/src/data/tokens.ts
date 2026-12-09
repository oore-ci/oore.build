// API tokens in words: what one may do, who it acts as, and whether it
// still works.
import type {
  ApiTokenSummary,
  CreateApiTokenRequest,
  TokenAbility,
  UserRole,
} from '@oore/client/models'
import { ago, span } from './time'

const DAY = 86_400

export const ABILITIES: Array<{ id: TokenAbility; title: string }> = [
  { id: 'read', title: 'Read' },
  { id: 'build', title: 'Build' },
  { id: 'release_operate', title: 'Pause and halt releases' },
  { id: 'release_manage', title: 'Manage releases' },
  { id: 'manage', title: 'Manage settings' },
]

export function abilityTitle(ability: TokenAbility): string {
  return ABILITIES.find((each) => each.id === ability)?.title ?? ability
}

export const EXPIRIES = [
  { id: '30', title: '30 days' },
  { id: '90', title: '90 days' },
  { id: '365', title: '1 year' },
  { id: 'never', title: 'Never' },
]

/** Roles from the most a token can hold to the least. */
const RANKED: Array<{ id: UserRole; title: string }> = [
  { id: 'owner', title: 'Owner' },
  { id: 'admin', title: 'Admin' },
  { id: 'developer', title: 'Developer' },
  { id: 'qa_viewer', title: 'QA viewer' },
]

function rank(role: UserRole | undefined): number {
  const at = RANKED.findIndex((each) => each.id === role)
  return at === -1 ? RANKED.length - 1 : at
}

/**
 * The roles a new token can hold: none above the person making it, and
 * none above the service account it acts as.
 */
export function tokenRoles(own: UserRole | undefined, account?: UserRole) {
  const ceiling = Math.max(rank(own), account ? rank(account) : 0)
  return RANKED.slice(ceiling)
}

/** The form for a new token. */
export interface TokenEdit {
  name: string
  /** A service account's id, or '' for the person themselves. */
  actsAs: string
  role: UserRole
  expiry: string
  abilities: Array<string>
  /** Abilities that wait for a person before each call. */
  asks: Array<string>
  /** Apps the token is kept to. None means every app the role reaches. */
  apps: Array<string>
}

export function newToken(role: UserRole): TokenEdit {
  return {
    name: '',
    actsAs: '',
    role,
    expiry: '90',
    abilities: ['read', 'build'],
    asks: [],
    apps: [],
  }
}

function abilities(ids: ReadonlyArray<string>): Array<TokenAbility> {
  return ABILITIES.filter((each) => ids.includes(each.id)).map(
    (each) => each.id,
  )
}

export function tokenBody(
  edit: TokenEdit,
  nowSeconds: number,
): CreateApiTokenRequest {
  const held = abilities(edit.abilities)
  return {
    name: edit.name.trim(),
    role: edit.role,
    expires_at:
      edit.expiry === 'never'
        ? undefined
        : nowSeconds + Number(edit.expiry) * DAY,
    abilities: held,
    // Only an ability the token holds can ask first.
    approval_abilities: abilities(edit.asks).filter((ability) =>
      held.includes(ability),
    ),
    project_ids: edit.apps,
    service_account_id: edit.actsAs || undefined,
  }
}

export function works(
  token: Pick<ApiTokenSummary, 'is_expired' | 'is_revoked'>,
): boolean {
  return !token.is_expired && !token.is_revoked
}

/** "deploy-bot · Developer · Read, Build · asks first · 1 app". */
export function tokenLine(token: ApiTokenSummary): string {
  const role = RANKED.find((each) => each.id === token.role)?.title
  const apps = (token.project_ids ?? []).length
  return [
    token.created_by_email,
    role,
    (token.abilities ?? []).map(abilityTitle).join(', '),
    (token.approval_abilities ?? []).length > 0 ? 'asks first' : undefined,
    apps === 0 ? undefined : apps === 1 ? '1 app' : `${apps} apps`,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** "Revoked", "Expired", "Used 2h ago · expires in 12d", "Never used". */
export function tokenStanding(
  token: ApiTokenSummary,
  nowSeconds: number,
): string {
  if (token.is_revoked) return 'Revoked'
  if (token.is_expired) return 'Expired'
  const used = token.last_used_at
    ? `Used ${ago(nowSeconds - token.last_used_at)}`
    : 'Never used'
  return token.expires_at
    ? `${used} · expires in ${span(token.expires_at - nowSeconds)}`
    : used
}

/** Tokens that work first, newest first within each group. */
export function sortedTokens(
  tokens: ReadonlyArray<ApiTokenSummary>,
): Array<ApiTokenSummary> {
  return tokens.toSorted(
    (one, other) =>
      Number(works(other)) - Number(works(one)) ||
      other.created_at - one.created_at,
  )
}
