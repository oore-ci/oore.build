// First setup of an Oore: which step comes next, and what each step may
// send. Pure rules; the requests are in `setup-actions.ts`.
import type {
  OidcConfigureRequest,
  SetupStatus,
  SetupSummaryResponse,
} from '@oore/client/models'
import { refusal, refusalCode } from './refusal'
import { isLoopback } from './opening'

export type Access = 'local' | 'oidc' | 'trusted_proxy'

export type SetupStep =
  | 'token'
  | 'access'
  | 'provider'
  | 'proxy'
  | 'owner'
  | 'finish'
  | 'done'

type Mode = Pick<SetupStatus, 'runtime_mode' | 'remote_auth_mode'>

export function accessOf(status: Mode): Access {
  if (status.runtime_mode === 'local') return 'local'
  return status.remote_auth_mode === 'trusted_proxy' ? 'trusted_proxy' : 'oidc'
}

export const ACCESS = [
  {
    id: 'local',
    title: 'Only me, on this Mac',
    meta: 'No password, this Mac only',
    next: 'owner',
  },
  {
    id: 'oidc',
    title: 'A team, with an identity provider',
    meta: 'Google, Entra ID, Okta, Auth0, Keycloak',
    next: 'provider',
  },
  {
    id: 'trusted_proxy',
    title: 'A team, behind an access proxy',
    meta: 'Finished in the terminal',
    next: 'proxy',
  },
] satisfies Array<{
  id: Access
  title: string
  meta: string
  /** The step this choice leads to. */
  next: SetupStep
}>

export function accessTitle(access: Access): string {
  return ACCESS.find(({ id }) => id === access)?.title ?? access
}

/**
 * The step to show. The daemon knows how far setup got; `at` is where this
 * page last sent the person, which the daemon cannot tell for a choice it
 * stores without moving on (who signs in) or for a step gone back to.
 */
export function setupStep(
  status: Pick<SetupStatus, 'is_configured' | 'state'> & Mode,
  hasSession: boolean,
  at?: SetupStep,
): SetupStep {
  if (status.is_configured) return 'done'
  if (!hasSession) return 'token'
  if (status.state === 'owner_created') return 'finish'
  if (at === 'access') return 'access'
  const saved = status.state === 'idp_configured'
  const access = accessOf(status)
  if (access === 'local') return saved || at === 'owner' ? 'owner' : 'access'
  if (access === 'trusted_proxy') return saved ? 'owner' : 'proxy'
  if (at === 'provider') return 'provider'
  return saved ? 'owner' : 'access'
}

export const PROVIDERS = [
  {
    id: 'google',
    title: 'Google',
    issuer: 'https://accounts.google.com',
    example: '',
    guide: 'google',
  },
  {
    id: 'microsoft',
    title: 'Microsoft Entra ID',
    issuer: '',
    example: 'https://login.microsoftonline.com/{tenant-id}/v2.0',
    guide: 'entra',
  },
  {
    id: 'okta',
    title: 'Okta',
    issuer: '',
    example: 'https://{your-domain}.okta.com',
    guide: 'okta',
  },
  {
    id: 'auth0',
    title: 'Auth0',
    issuer: '',
    example: 'https://{your-domain}.auth0.com/',
    guide: 'auth0',
  },
  {
    id: 'keycloak',
    title: 'Keycloak',
    issuer: '',
    example: 'https://{host}/realms/{realm}',
    guide: 'keycloak',
  },
  {
    id: 'custom',
    title: 'Another provider',
    issuer: '',
    example: 'https://issuer.example.com',
    guide: '',
  },
]

export function provider(id: string) {
  return PROVIDERS.find((known) => known.id === id) ?? PROVIDERS[0]
}

export function guideFor(id: string): string {
  const page = provider(id)?.guide
  return `https://docs.oore.build/team/access/oidc${page ? `/${page}` : ''}`
}

const OKTA = ['.okta.com', '.oktapreview.com', '.okta-emea.com']
const MICROSOFT = [
  'login.microsoftonline.com',
  'login.microsoftonline.us',
  'login.chinacloudapi.cn',
]

/** The provider an issuer address belongs to, for a setup come back to. */
export function providerOf(issuer: string): string {
  if (issuer.replace(/\/+$/, '') === 'https://accounts.google.com') {
    return 'google'
  }
  if (!URL.canParse(issuer)) return 'custom'
  const { hostname, pathname } = new URL(issuer)
  if (pathname.includes('/realms/')) return 'keycloak'
  if (hostname.endsWith('.auth0.com')) return 'auth0'
  if (OKTA.some((ending) => hostname.endsWith(ending))) return 'okta'
  return MICROSOFT.includes(hostname) ? 'microsoft' : 'custom'
}

export interface ProviderForm {
  issuer: string
  clientId: string
  secret: string
  /** Drop the stored secret: the provider has a public client. */
  dropSecret: boolean
}

/** What to send for the identity provider, or the sentence that stops it. */
export function providerAsk(
  form: ProviderForm,
  saved:
    | Pick<
        SetupSummaryResponse,
        'issuer_url' | 'client_id' | 'has_client_secret'
      >
    | undefined,
): { body: OidcConfigureRequest } | { refused: string } {
  const issuer = form.issuer.trim()
  const clientId = form.clientId.trim()
  const secret = form.secret.trim()
  if (!URL.canParse(issuer)) return { refused: 'Enter the issuer address' }
  if (!clientId) return { refused: 'Enter the client ID' }
  const moved =
    !!saved?.has_client_secret &&
    (saved.issuer_url !== issuer || saved.client_id !== clientId)
  if (moved && !secret && !form.dropSecret) {
    return { refused: 'Enter the secret for this client' }
  }
  const body: OidcConfigureRequest = { issuer_url: issuer, client_id: clientId }
  if (secret) body.client_secret = secret
  else if (form.dropSecret) body.clear_client_secret = true
  return { body }
}

const MOST_EMAIL = 254

/** The owner's label on a local Oore, or nothing when it is not one. */
export function ownerLabel(typed: string): string | undefined {
  const label = typed.trim().toLowerCase()
  return label.length <= MOST_EMAIL && /^[^@\s]+@[^@\s]+$/.test(label)
    ? label
    : undefined
}

const ENDED = ['session_expired', 'invalid_session']

/** The setup session is over: only a new token carries on. */
export function setupEnded(cause: unknown): boolean {
  return ENDED.includes(refusalCode(cause) ?? '')
}

export const SESSION_OVER = 'Setup session ended. Enter a new token.'

export function setupRefusal(cause: unknown): string {
  switch (refusalCode(cause)) {
    case 'token_expired':
      return 'That token has expired. Make a new one.'
    case 'token_consumed':
      return 'That token was already used. Make a new one.'
    case 'invalid_token':
      return 'That is not the setup token'
    case 'session_expired':
    case 'invalid_session':
      return SESSION_OVER
    case 'already_configured':
      return 'This Oore is already set up'
    case 'oidc_secret_reentry_required':
      return 'Enter the secret for this client'
    case 'trusted_proxy_identity_missing':
      return 'The proxy sent no identity header'
    case 'trusted_proxy_peer_not_allowed':
      return 'This did not come through the trusted proxy'
    case 'trusted_proxy_owner_email_mismatch':
      return 'The proxy signed in someone other than the owner'
    default:
      return refusal(cause, 'Could not save that')
  }
}

function origin(address: string | null): string | undefined {
  if (!address || !URL.canParse(address)) return undefined
  const url = new URL(address)
  const plain =
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  return plain ? url.toString().replace(/\/+$/, '') : undefined
}

export interface SetupLink {
  /** The address without the token and the backend it named. */
  address: string
  token?: string
  /** An Oore to switch to before anything is asked. */
  use?: string
  /** The link is for an Oore this browser may not switch to by itself. */
  refused?: boolean
}

/**
 * Reads the link `oore setup` opens: `/setup?backend=…#bootstrap_token=…`.
 * A link may point this browser at a saved Oore, or at one on this machine
 * from a page on this machine. Any other backend is refused with its token.
 */
export function setupLink(
  url: Pick<URL, 'pathname' | 'search' | 'hash' | 'hostname'>,
  inUse: string,
  saved: Array<string>,
): SetupLink {
  const query = new URLSearchParams(url.search)
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ''))
  const named = query.get('backend')
  const backend = origin(named)
  const token = fragment.get('bootstrap_token')?.trim() || undefined
  query.delete('backend')
  fragment.delete('bootstrap_token')
  const search = query.size ? `?${query}` : ''
  const hash = fragment.size ? `#${fragment}` : ''
  const link: SetupLink = { address: `${url.pathname}${search}${hash}` }
  if (named === null || backend === origin(inUse)) {
    if (token) link.token = token
    return link
  }
  const known = backend
    ? saved.find((one) => origin(one) === backend)
    : undefined
  const here =
    backend && isLoopback(new URL(backend).hostname) && isLoopback(url.hostname)
  if (!known && !here) {
    link.refused = true
    return link
  }
  link.use = known ?? backend
  if (token) link.token = token
  return link
}

export const OTHER_OORE = 'This setup link is for another Oore'
