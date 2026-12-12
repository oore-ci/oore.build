// The frame every screen sits in: the sidebar, and above the page the one
// Notice for a state that blocks the whole app.
import { isOoreApiError } from '@oore/client/client'
import type { User } from '@oore/client/models'
import { getMeOptions } from '@oore/client/solid-query'
import { useIsRouting, useLocation } from '@solidjs/router'
import type { JSX } from '@solidjs/web'
import { useQuery } from '@tanstack/solid-query'
import {
  createEffect,
  createMemo,
  Errored,
  For,
  lazy,
  Loading,
  Show,
} from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { isTester } from '../data/permissions'
import { session } from '../data/session'
import { signInHref, standsAlone } from '../data/opening'
import type { Blocker } from '../kit/notice'
import { Pending } from '../kit/pending'
import { placesFor, settingsFor } from './places'
import { Wordmark } from './wordmark'

const demo = import.meta.env.VITE_DEMO_MODE === 'true'

const Search = lazy(() =>
  import('./search').then((module) => ({ default: module.Search })),
)
const NeedsDot = lazy(() => import('./needs-dot'))
const RoutingProgress = lazy(() => import('./routing-progress'))
const Failed = lazy(() =>
  import('./failed').then((module) => ({ default: module.Failed })),
)
const Notice = lazy(() =>
  import('../kit/notice').then((module) => ({ default: module.Notice })),
)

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
  const token = createMemo(() => session().token)
  createEffect(token, (next) => {
    if (!next || demo) return undefined
    let stop: (() => void) | undefined
    let left = false
    void import('../data/live').then((live) => {
      if (!left) stop = live.followLiveEvents()
    })
    return () => {
      left = true
      stop?.()
    }
  })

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
        <Sidebar user={me.data?.user} />
      </Show>
      <main class="main">
        <Loading>
          <Show when={routing()}>
            <RoutingProgress />
          </Show>
        </Loading>
        <Show when={!alone() && blocker()}>
          {(now) => (
            <Loading>
              <Notice blocker={now()} />
            </Loading>
          )}
        </Show>
        <Errored
          fallback={(cause, reset) => (
            <Loading>
              <Failed cause={cause()} onRetry={reset} />
            </Loading>
          )}
        >
          <Loading fallback={<Pending />}>{props.children}</Loading>
        </Errored>
      </main>
    </div>
  )
}

function Sidebar(props: { user?: User }) {
  const role = createMemo(() => session().role)
  const places = createMemo(() => placesFor(role()))
  const settings = createMemo(() => settingsFor(role()))
  return (
    <aside class="side">
      <a href="/" aria-label="Oore home">
        <Wordmark />
      </a>
      <Loading
        fallback={
          <div class="find" aria-hidden="true">
            <span>Search</span>
          </div>
        }
      >
        <Search />
      </Loading>
      <nav class="nav" aria-label="Workspace">
        <For each={places()} keyed={(place) => place.href}>
          {(place) => (
            <a href={place().href}>
              <span>{place().title}</span>
              <Show when={place().href === '/' && !isTester(role())}>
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
        <Show when={settings()[0]}>
          {(first) => (
            <a class="po" href={first().href}>
              <span>Settings</span>
            </a>
          )}
        </Show>
      </nav>
      <Show when={settings().length > 0}>
        <nav class="nav s" aria-labelledby="nav-settings">
          <div class="navh" id="nav-settings">
            Settings
          </div>
          <For each={settings()} keyed={(place) => place.href}>
            {(place) => (
              <a href={place().href}>
                <span>{place().title}</span>
              </a>
            )}
          </For>
        </nav>
      </Show>
      <Errored fallback={() => undefined}>
        <Loading>
          <Show when={props.user}>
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
