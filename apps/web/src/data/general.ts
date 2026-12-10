// General settings: who can reach this Oore, how they sign in, and what
// agents and AI may do.
import type {
  AiProvider,
  AiSettings,
  ConfigureExternalAccessOidcRequest,
  ExternalAccessNetworkSettings,
  ExternalAccessPreflightResponse,
  GetExternalAccessOidcResponse,
  InstancePreferences,
  RemoteAuthMode,
  TrustedProxySettingsPublic,
  UpdateAiSettingsRequest,
  UpdateExternalAccessNetworkSettingsRequest,
  UpdateInstancePreferencesRequest,
  UpdateTrustedProxySettingsRequest,
} from '@oore/client/models'

export const PROVIDERS: Array<{ id: AiProvider; title: string }> = [
  { id: 'anthropic', title: 'Anthropic' },
  { id: 'openai_compatible', title: 'OpenAI compatible' },
]

export const SIGN_INS: Array<{ id: RemoteAuthMode; title: string }> = [
  { id: 'oidc', title: 'OIDC' },
  { id: 'trusted_proxy', title: 'Trusted proxy' },
]

/** What the page's own fields hold; the sheets keep theirs. */
export interface GeneralEdit {
  mcp: boolean
  /** The Mac that runs Oore takes no builds itself. */
  paused: boolean
  ai: boolean
  provider: AiProvider
  model: string
  /** Sent only when typed. */
  key: string
  baseUrl: string
  auto: boolean
}

export function generalEdit(
  preferences: InstancePreferences,
  ai: AiSettings | undefined,
): GeneralEdit {
  return {
    mcp: preferences.mcp_enabled,
    paused: preferences.direct_macos_runner_paused,
    ai: ai?.enabled ?? false,
    provider: ai?.provider ?? 'anthropic',
    model: ai?.model ?? '',
    key: '',
    baseUrl: ai?.base_url ?? '',
    auto: ai?.auto_explain ?? false,
  }
}

const PREFERENCES = ['mcp', 'paused'] as const
const AI = ['ai', 'provider', 'model', 'key', 'baseUrl', 'auto'] as const

/** How many answers changed, by where they are saved. */
export function unsaved(before: GeneralEdit, now: GeneralEdit) {
  const differs = (key: keyof GeneralEdit) => before[key] !== now[key]
  return {
    preferences: PREFERENCES.filter(differs).length,
    ai: AI.filter(differs).length,
  }
}

export function preferencesBody(
  preferences: Pick<InstancePreferences, 'key_storage_mode'>,
  now: Pick<GeneralEdit, 'mcp' | 'paused'>,
): UpdateInstancePreferencesRequest {
  return {
    key_storage_mode: preferences.key_storage_mode,
    mcp_enabled: now.mcp,
    direct_macos_runner_paused: now.paused,
  }
}

export function aiBody(now: GeneralEdit): UpdateAiSettingsRequest {
  return {
    enabled: now.ai,
    provider: now.provider,
    model: now.model.trim(),
    api_key: now.key || undefined,
    base_url:
      now.provider === 'openai_compatible' ? now.baseUrl.trim() : undefined,
    auto_explain: now.auto,
  }
}

/** "12 of 200 today", once AI has been asked today. */
export function aiUse(
  ai: Pick<AiSettings, 'calls_today' | 'daily_limit' | 'enabled'> | undefined,
): string | undefined {
  if (!ai?.enabled || ai.calls_today === 0) return undefined
  return `${ai.calls_today} of ${ai.daily_limit} today`
}

function list(text: string): Array<string> {
  return text
    .split(/[,\s]+/)
    .map((each) => each.trim())
    .filter(Boolean)
}

export interface NetworkEdit {
  publicUrl: string
  /** Origins separated by commas. */
  origins: string
  artifactUrl: string
}

export function networkEdit(
  settings: ExternalAccessNetworkSettings,
): NetworkEdit {
  return {
    publicUrl: settings.public_url ?? '',
    origins: settings.allowed_origins.join(', '),
    artifactUrl: settings.artifact_delivery_url ?? '',
  }
}

export function networkError(edit: NetworkEdit): string | undefined {
  return list(edit.origins).length === 0
    ? 'Add at least one allowed origin'
    : undefined
}

export function networkBody(
  edit: NetworkEdit,
): UpdateExternalAccessNetworkSettingsRequest {
  return {
    public_url: edit.publicUrl.trim() || undefined,
    artifact_delivery_url: edit.artifactUrl.trim() || undefined,
    allowed_origins: list(edit.origins),
  }
}

/** "ci.acme.dev", or nothing before a public address is set. */
export function networkLine(
  settings: Pick<ExternalAccessNetworkSettings, 'public_url'>,
): string | undefined {
  const url = settings.public_url
  if (!url) return undefined
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export interface SignInEdit {
  mode: RemoteAuthMode
  issuer: string
  clientId: string
  clientSecret: string
  header: string
  /** Address ranges separated by commas. */
  proxies: string
  sharedSecret: string
}

export function signInEdit(
  mode: RemoteAuthMode,
  oidc: GetExternalAccessOidcResponse | undefined,
  proxy: TrustedProxySettingsPublic | undefined,
): SignInEdit {
  return {
    mode,
    issuer: oidc?.issuer_url ?? '',
    clientId: oidc?.client_id ?? '',
    clientSecret: '',
    header: proxy?.user_email_header ?? 'x-oore-user-email',
    proxies: (proxy?.trusted_proxy_cidrs ?? []).join(', '),
    sharedSecret: '',
  }
}

export function signInError(edit: SignInEdit): string | undefined {
  if (edit.mode === 'trusted_proxy') {
    if (edit.header.trim() === '') return 'Add the email header'
    return list(edit.proxies).length === 0
      ? 'Add the proxy address range'
      : undefined
  }
  if (edit.issuer.trim() === '') return 'Add the issuer URL'
  return edit.clientId.trim() === '' ? 'Add the client ID' : undefined
}

export function oidcBody(edit: SignInEdit): ConfigureExternalAccessOidcRequest {
  return {
    issuer_url: edit.issuer.trim(),
    client_id: edit.clientId.trim(),
    client_secret: edit.clientSecret.trim() || undefined,
  }
}

export function proxyBody(edit: SignInEdit): UpdateTrustedProxySettingsRequest {
  return {
    user_email_header: edit.header.trim(),
    trusted_proxy_cidrs: list(edit.proxies),
    shared_secret: edit.sharedSecret.trim() || undefined,
  }
}

/** "OIDC · accounts.acme.dev", "Trusted proxy · x-oore-user-email". */
export function signInLine(
  mode: RemoteAuthMode,
  oidc: Pick<GetExternalAccessOidcResponse, 'issuer_url'> | undefined,
  proxy: Pick<TrustedProxySettingsPublic, 'user_email_header'> | undefined,
): string {
  const title = SIGN_INS.find((each) => each.id === mode)?.title ?? mode
  if (mode === 'trusted_proxy') {
    return proxy ? `${title} · ${proxy.user_email_header}` : title
  }
  if (!oidc) return title
  try {
    return `${title} · ${new URL(oidc.issuer_url).host}`
  } catch {
    return `${title} · ${oidc.issuer_url}`
  }
}

/** The readiness checks that stop external access from being turned on. */
export function blockers(
  preflight: Pick<ExternalAccessPreflightResponse, 'checks'> | undefined,
) {
  return (preflight?.checks ?? []).filter((check) => !check.ok)
}
