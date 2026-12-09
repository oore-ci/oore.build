// Demo mode: the whole API answered in the browser from the demo dataset of
// apps/web, so demo.oore.build needs no daemon. This module is only ever
// loaded when VITE_DEMO_MODE is "true"; `tools/check-build.ts` fails a
// production build that contains it.
import { OoreApiError } from '@oore/client/client'
import { localLogin } from '@oore/client/operations'
import { FetchInterceptor } from '@mswjs/interceptors/fetch'
import { defineNetwork, InterceptorSource } from 'msw/experimental'
import { allHandlers } from 'web-src/demo/handlers'
import { DEMO_INSTANCE_ID, DEMO_INSTANCE_LABEL } from 'web-src/demo/seed'
import { readDemoScenario, resetDemoState } from 'web-src/demo/state'
import { isDemoMutationBlocked, READ_ONLY_REASON } from 'web-src/lib/demo-mode'
import { client, guardRequests } from './client'
import { restoreSession, session } from './session'
import { standsAlone } from './sign-in'

function seedInstance(): void {
  const instance = {
    id: DEMO_INSTANCE_ID,
    label: DEMO_INSTANCE_LABEL,
    url: location.origin,
    addedAt: Date.now(),
  }
  localStorage.setItem(
    'oore_instances',
    JSON.stringify({
      state: {
        instances: { [DEMO_INSTANCE_ID]: instance },
        activeInstanceId: DEMO_INSTANCE_ID,
      },
      version: 0,
    }),
  )
}

/** The demo opens signed in as its owner; the daemon's Local Only login. */
async function signInAsOwner(): Promise<void> {
  const data = await localLogin({ client: client(), body: {} })
  localStorage.setItem(
    `oore_auth_token_${DEMO_INSTANCE_ID}`,
    data.session_token,
  )
  localStorage.setItem(
    `oore_auth_expires_${DEMO_INSTANCE_ID}`,
    String(data.expires_at),
  )
  localStorage.setItem(
    `oore_auth_user_${DEMO_INSTANCE_ID}`,
    JSON.stringify(data.user),
  )
}

export async function enableDemo(): Promise<void> {
  resetDemoState(readDemoScenario(location.search))

  defineNetwork({
    handlers: allHandlers,
    context: { quiet: true },
    sources: [
      new InterceptorSource({
        // SAFETY: MSW and its interceptor dependency expose equal runtime interceptors with distinct private emitter types.
        interceptors: [new FetchInterceptor() as never],
      }),
    ],
    // Fonts and code chunks are not API calls: let them through quietly.
    onUnhandledFrame: () => {},
  }).enable()

  guardRequests((request) => {
    const path = new URL(request.url).pathname
    if (!isDemoMutationBlocked(request.method.toUpperCase(), path)) return
    throw new OoreApiError(READ_ONLY_REASON, {
      code: 'demo_read_only',
      request,
      response: new Response(null, { status: 403 }),
    })
  })

  seedInstance()
  restoreSession()
  // Someone who signed out and stayed on the sign-in page picks a person.
  if (!session().token && !standsAlone(location.pathname)) {
    await signInAsOwner()
    restoreSession()
  }
}
