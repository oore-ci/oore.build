// Signing in to the Oore in use: one button, whatever way it asks for.
import { getSetupStatusOptions } from '@oore/client/solid-query'
import type { SetupStatus } from '@oore/client/models'
import { useNavigate, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, lazy, onSettled, Show } from 'solid-js'
import { scoped, spared, unsigned } from '../data/cache'
import { client } from '../data/client'
import { session } from '../data/session'
import { chooseInstance, savedInstances } from '../data/session-edit'
import {
  addressOf,
  ELSEWHERE,
  isLoopback,
  recoveryFrom,
  safeRedirect,
  signInRefusal,
  signInWay,
  wayVerb,
} from '../data/sign-in'
import { signIn } from '../data/sign-in-actions'
import {
  Button,
  Field,
  Page,
  Row,
  Section,
  Sheet,
  type StateName,
} from '../kit'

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
  const [adding, setAdding] = createSignal(false)
  const [address, setAddress] = createSignal('')
  const [addressError, setAddressError] = createSignal<string>()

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
  const others = () =>
    savedInstances().filter(({ id }) => id !== session().instance.id)

  const add = () => {
    const origin = addressOf(address())
    if (!origin) {
      setAddressError('Enter the address of your Oore')
      return
    }
    chooseInstance({ baseUrl: origin })
    setAdding(false)
    setAddress('')
    setRefused(undefined)
  }

  return (
    <Page
      title="Sign in"
      meta={host()}
      state={state()}
      action={action()}
      menu={[
        {
          title: 'Use another Oore',
          onAct: () => {
            setAddressError(undefined)
            setAdding(true)
          },
        },
      ]}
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
      <Show when={others().length > 0}>
        <Section title="Other Oores">
          <For each={others()} keyed={(other) => other.id}>
            {(other) => (
              <Row title={other().label} meta={new URL(other().baseUrl).host}>
                <Button
                  onClick={() => {
                    setRefused(undefined)
                    chooseInstance({ id: other().id })
                  }}
                >
                  Use
                </Button>
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Sheet
        open={adding()}
        title="Use another Oore"
        verb="Use"
        error={addressError()}
        onClose={() => setAdding(false)}
        onDone={add}
      >
        <Field
          kind="text"
          label="Address"
          value={address()}
          placeholder="ci.example.com"
          onChange={setAddress}
        />
      </Sheet>
    </Page>
  )
}
