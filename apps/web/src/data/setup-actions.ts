// The requests of first setup. Each carries the setup session's token and
// asks the daemon again how far setup has got.
import type { OidcConfigureRequest } from '@oore/client/models'
import {
  completeSetup,
  configureOidc,
  setupLocalOwnerCreate,
  setupOidcStart,
  setupOwnerClaimTrustedProxy,
  setupPreferences,
  verifyBootstrapToken,
} from '@oore/client/operations'
import { cache } from './cache'
import { client, clientWith } from './client'
import { queryHasTag } from './live-events'
import { session } from './session'
import { SESSION_OVER, type Access } from './setup'
import {
  extendSetupSession,
  forgetSetupSession,
  keepSetupSession,
  setupSession,
} from './setup-session'

const SETUP = new Set(['Setup'])

/** Resolves once the daemon has said again where setup stands. */
function asked(): Promise<void> {
  return cache.invalidateQueries({
    predicate: (query) => queryHasTag(query, SETUP),
  })
}

function held() {
  const now = setupSession()
  if (!now) throw new Error(SESSION_OVER)
  return clientWith(now.token)
}

export async function startSetup(token: string): Promise<void> {
  const answer = await verifyBootstrapToken({
    client: client(),
    body: { token },
  })
  keepSetupSession({
    token: answer.session_token,
    expiresAt: answer.expires_at,
  })
  await asked()
}

export async function chooseAccess(access: Access): Promise<void> {
  const answer = await setupPreferences({
    client: held(),
    body:
      access === 'local'
        ? { runtime_mode: 'local' }
        : { runtime_mode: 'remote', remote_auth_mode: access },
  })
  extendSetupSession(answer.session_expires_at)
  await asked()
}

export async function saveProvider(body: OidcConfigureRequest): Promise<void> {
  const answer = await configureOidc({ client: held(), body })
  extendSetupSession(answer.session_expires_at)
  await asked()
}

export async function createLocalOwner(email: string): Promise<void> {
  const answer = await setupLocalOwnerCreate({
    client: held(),
    body: { email },
  })
  extendSetupSession(answer.session_expires_at)
  await asked()
}

export async function claimProxyOwner(): Promise<void> {
  const answer = await setupOwnerClaimTrustedProxy({ client: held() })
  extendSetupSession(answer.session_expires_at)
  await asked()
}

/** Leaves for the identity provider; `/auth/callback` finishes the proof. */
export async function proveOwner(): Promise<void> {
  const started = await setupOidcStart({
    client: held(),
    body: { redirect_uri: `${location.origin}/auth/callback` },
  })
  sessionStorage.setItem('oore_oidc_state', started.state)
  sessionStorage.setItem('oore_oidc_instance', session().instance.id)
  sessionStorage.setItem('oore_oidc_flow', 'setup_owner')
  location.assign(started.authorization_url)
}

export async function finishSetup(): Promise<void> {
  await completeSetup({ client: held() })
  forgetSetupSession()
  await asked()
}
