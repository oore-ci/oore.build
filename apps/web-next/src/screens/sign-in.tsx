// Signing in to the Oore in use: one button, whatever way it asks for.
import { getSetupStatusOptions } from '@oore/client/solid-query'
import type { SetupStatus } from '@oore/client/models'
import { useNavigate, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, lazy, onSettled, Show } from 'solid-js'
import { scoped, spared, unsigned } from '../data/cache'
import { client } from '../data/client'
import { session } from '../data/session'
import { chooseInstance } from '../data/session-edit'
import {
  ELSEWHERE,
  isLoopback,
  recoveryFrom,
  safeRedirect,
  signInRefusal,
  signInWay,
  wayVerb,
} from '../data/sign-in'
import { signIn } from '../data/sign-in-actions'
import { Field, Page, Section, type StateName } from '../kit'
import { useOtherOores } from './other-oores'

// The demo has no daemon to sign in to: it offers its people instead.
const DemoPeople =
  import.meta.env.VITE_DEMO_MODE === 'true'
    ? lazy(() => import('./demo-people'))
    : undefined

export default function SignIn() {
  return <Entry />
}

function Asked() {
  const status = useQuery(() =>
    spared(unsigned(scoped(getSetupStatusOptions({ client: client() })))),
  )
  // Nothing while the Oore is being asked; no status when it did not answer.
  const said = () =>
    status.data === undefined ? undefined : { status: status.data ?? undefined }
  return (
    <Show when={said()}>
      {(answered) => <SignInPage status={answered().status} />}
    </Show>
  )
}

const Entry = DemoPeople ?? Asked

function SignInPage(props: { status: SetupStatus | undefined }) {
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const back = () =>
    safeRedirect(String(search.redirect ?? ''), location.origin)
  // The token leaves the address bar at once; it is sent only on sign-in.
  const [recovery, setRecovery] = createSignal(recoveryFrom(location.hash))
  const [email, setEmail] = createSignal('')
  const [pending, setPending] = createSignal(false)
  const [refused, setRefused] = createSignal<string>()
  const oores = useOtherOores((target) => {
    setRefused(undefined)
    // An Oore this browser is still signed in to needs no sign-in.
    if (chooseInstance(target)) navigate(back() ?? '/', { replace: true })
  })

  const host = () => new URL(session().instance.baseUrl).host
  const way = () =>
    props.status
      ? signInWay(
          props.status,
          recovery() !== undefined,
          isLoopback(location.hostname) &&
            isLoopback(new URL(session().instance.baseUrl).hostname),
        )
      : undefined

  const go = async () => {
    const how = way()
    if (!how || how === 'elsewhere') return
    setPending(true)
    setRefused(undefined)
    const token = recovery()
    setRecovery(undefined)
    try {
      const done = await signIn(how, {
        back: back(),
        email: email(),
        recovery: token,
      })
      if (done) navigate(back() ?? '/', { replace: true })
      // Otherwise the browser is leaving for the identity provider.
    } catch (cause) {
      setRefused(signInRefusal(cause))
      setPending(false)
    }
  }

  onSettled(() => {
    if (location.hash.includes('recovery=')) {
      history.replaceState(null, '', `${location.pathname}${location.search}`)
    }
    // A set-up Oore behind a proxy has already checked who this is.
    if (way() === 'trusted_proxy' && props.status?.is_configured) void go()
  })

  const bad: StateName = 'bad'
  const state = () => {
    const line =
      refused() ??
      (way() === 'elsewhere' ? ELSEWHERE : undefined) ??
      (props.status ? undefined : `Can't reach ${host()}`)
    return line ? { is: bad, text: line } : undefined
  }
  const action = () => {
    const how = way()
    if (props.status?.setup_mode && how !== 'local') {
      return { verb: 'Set up Oore', href: '/setup' }
    }
    if (!how || how === 'elsewhere') return undefined
    return { verb: wayVerb(how), pending: pending(), onAct: () => void go() }
  }

  return (
    <Page
      title="Sign in"
      meta={host()}
      state={state()}
      action={action()}
      menu={[oores.item]}
    >
      <Show when={way() === 'local'}>
        <Section title="Account">
          <Field
            kind="text"
            label="Email"
            value={email()}
            placeholder="Only with several people"
            onChange={setEmail}
          />
        </Section>
      </Show>
      <oores.Rows />
      <oores.Sheet />
    </Page>
  )
}
