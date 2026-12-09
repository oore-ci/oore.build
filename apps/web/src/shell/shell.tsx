// The frame every screen sits in: the sidebar, and above the page the one
// Notice for a state that blocks the whole app.
import { isOoreApiError } from '@oore/client/client'
import { getMeOptions } from '@oore/client/solid-query'
import { useIsRouting, useLocation } from '@solidjs/router'
import type { JSX } from '@solidjs/web'
import { useQuery } from '@tanstack/solid-query'
import { Progress } from '@ui-sdk/solid/progress'
import { createEffect, Errored, For, lazy, Loading, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { isTester } from '../data/permissions'
import { session } from '../data/session'
import { signInHref, standsAlone } from '../data/opening'
import { Notice, type Blocker } from '../kit/notice'
import { Pending } from '../kit/pending'
import { Failed } from './failed'
import { placesFor, settingsFor } from './places'
import { Search } from './search'
import { Wordmark } from './wordmark'

const demo = import.meta.env.VITE_DEMO_MODE === 'true'

const NeedsDot = lazy(() => import('./needs-dot'))

/** Answers a proxy gives when the daemon behind it is not there. */
const GATEWAY_ERRORS = new Set([502, 503, 504])

function isUnreachable(cause: unknown): boolean {
  if (!isOoreApiError(cause)) return true
  return GATEWAY_ERRORS.has(cause.status)
}

export function Shell(props: { children: JSX.Element }) {
  const me = useQuery(() => scoped(getMeOptions({ client: client() })))
  // The page on screen stays until the next one has its answer; this says
  // the click was heard.
  const routing = useIsRouting()
  const location = useLocation()
  // Signing in and first setup stand alone, without the sidebar.
  const alone = () => standsAlone(location.pathname)

  // The demo answers every request in the browser and has no event stream.
  // The stream's code arrives after the first paint; it is not needed for it.
  createEffect(
    () => session().token,
    (token) => {
      if (!token || demo) return undefined
      let stop: (() => void) | undefined
      let left = false
      void import('../data/live').then((live) => {
        if (!left) stop = live.followLiveEvents()
      })
      return () => {
        left = true
        stop?.()
      }
    },
  )

  const blocker = (): Blocker | undefined => {
    if (!session().token) {
      return {
        is: 'need',
        title: 'Signed out',
        action: {
          verb: 'Sign in',
          href: signInHref(
            `${location.pathname}${location.search}`,
            window.location.origin,
          ),
        },
      }
    }
    // Any other error status still means the daemon answered.
    if (me.isError && isUnreachable(me.error)) {
      return {
        is: 'bad',
        title: `Can't reach ${new URL(session().instance.baseUrl).host}`,
        action: {
          verb: 'Try now',
          pending: me.isFetching,
          onAct: () => void me.refetch(),
        },
      }
    }
    return undefined
  }

  return (
    <div class={['app', { alone: alone() }]}>
      <Show
        when={!alone()}
        fallback={
          <header class="top">
            <Wordmark />
          </header>
        }
      >
        <Sidebar />
      </Show>
      <main class="main">
        <Loading>
          <Show when={routing()}>
            <Progress class="going" aria-label="Loading" />
          </Show>
        </Loading>
        <Show when={!alone() && blocker()}>
          {(now) => <Notice blocker={now()} />}
        </Show>
        <Errored
          fallback={(cause, reset) => (
            <Failed cause={cause()} onRetry={reset} />
          )}
        >
          <Loading fallback={<Pending />}>{props.children}</Loading>
        </Errored>
      </main>
    </div>
  )
}

function Sidebar() {
  const me = useQuery(() => scoped(getMeOptions({ client: client() })))
  return (
    <aside class="side">
      <a href="/" aria-label="Oore home">
        <Wordmark />
      </a>
      <Search />
      <nav class="nav" aria-label="Workspace">
        <For each={placesFor(session().role)}>
          {(place) => (
            <a href={place.href}>
              <span>{place.title}</span>
              <Show when={place.href === '/' && !isTester(session().role)}>
                <Errored fallback={() => undefined}>
                  <Loading>
                    <NeedsDot />
                  </Loading>
                </Errored>
              </Show>
            </a>
          )}
        </For>
        <a class="po" href="/account">
          <span>Account</span>
        </a>
        <Show when={settingsFor(session().role)[0]}>
          {(first) => (
            <a class="po" href={first().href}>
              <span>Settings</span>
            </a>
          )}
        </Show>
      </nav>
      <Show when={settingsFor(session().role).length > 0}>
        <nav class="nav s" aria-labelledby="nav-settings">
          <div class="navh" id="nav-settings">
            Settings
          </div>
          <For each={settingsFor(session().role)}>
            {(place) => (
              <a href={place.href}>
                <span>{place.title}</span>
              </a>
            )}
          </For>
        </nav>
      </Show>
      <Errored fallback={() => undefined}>
        <Loading>
          <Show when={me.data?.user}>
            {(user) => (
              <a class="who" href="/account">
                {user().display_name?.trim() || user().email}
              </a>
            )}
          </Show>
        </Loading>
      </Errored>
    </aside>
  )
}
