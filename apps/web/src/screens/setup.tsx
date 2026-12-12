// First setup of an Oore: one page that shows the step that comes next.
import type { SetupStatus } from '@oore/client/models'
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onSettled,
  Show,
  Switch,
} from 'solid-js'
import { session } from '../data/session'
import {
  ACCESS,
  OTHER_OORE,
  SESSION_OVER,
  setupEnded,
  setupRefusal,
  setupStep,
  type SetupStep,
} from '../data/setup'
import { chooseAccess, startSetup } from '../data/setup-actions'
import { takeLinked } from '../data/setup-link'
import {
  endSetupSessionAt,
  forgetSetupSession,
  setupSession,
} from '../data/setup-session'
import { useSetupStatus } from '../data/use-setup'
import SetupFinish from './setup-finish'
import SetupOwner from './setup-owner'
import SetupProvider from './setup-provider'
import {
  Button,
  Copy,
  Field,
  Page,
  Row,
  Section,
  type MenuItem,
  type StateName,
} from '../kit'

const PROXY_COMMAND = 'oore setup --interface terminal --access trusted-proxy'

/** What every step is given: the page's frame and how to ask the daemon. */
export interface SetupFlow {
  host: () => string
  pending: () => boolean
  line: () => { is: StateName; text: string } | undefined
  refuse: (sentence: string) => void
  /** Asks, then shows `next`. A refusal becomes the page's red line. */
  run: (work: () => Promise<void>, next?: SetupStep) => Promise<void>
  /** "Change who signs in", for steps that may still go back. */
  back: Array<MenuItem>
  show: (step: SetupStep) => void
}

export default function Setup() {
  const status = useSetupStatus()
  // Nothing while the Oore is being asked; no status when it did not answer.
  const said = () =>
    status.data === undefined ? undefined : { status: status.data ?? undefined }
  return (
    <Show when={said()}>
      {(answered) => <SetupPage status={answered().status} />}
    </Show>
  )
}

function SetupPage(props: { status: SetupStatus | undefined }) {
  const linked = takeLinked()
  const [at, setAt] = createSignal<SetupStep>()
  const [pending, setPending] = createSignal(false)
  const [refused, setRefused] = createSignal(
    linked?.refused ? OTHER_OORE : undefined,
  )
  const [finishedHere, setFinishedHere] = createSignal(false)
  const [token, setToken] = createSignal('')
  const [choosing, setChoosing] = createSignal<string>()

  const host = () => new URL(session().instance.baseUrl).host
  const step = () =>
    props.status
      ? setupStep(props.status, setupSession() !== undefined, at())
      : undefined

  const run = async (work: () => Promise<void>, next?: SetupStep) => {
    setPending(true)
    setRefused(undefined)
    try {
      await work()
      if (next) setAt(next)
    } catch (cause) {
      if (setupEnded(cause)) forgetSetupSession()
      setRefused(setupRefusal(cause))
    } finally {
      setPending(false)
    }
  }

  const bad: StateName = 'bad'
  const line = () => {
    const text =
      refused() ?? (props.status ? undefined : `Can't reach ${host()}`)
    return text ? { is: bad, text } : undefined
  }
  const flow: SetupFlow = {
    host,
    pending,
    line,
    refuse: setRefused,
    run,
    back: [
      {
        title: 'Change who signs in',
        onAct: () => {
          setRefused(undefined)
          setAt('access')
        },
      },
    ],
    show: (next) => {
      setRefused(undefined)
      setAt(next)
    },
  }

  const expiresAt = createMemo(() => setupSession()?.expiresAt)
  createEffect(expiresAt, (at) =>
    at ? endSetupSessionAt(at, () => setRefused(SESSION_OVER)) : undefined,
  )

  const start = (typed: string) => {
    const value = typed.trim()
    if (!value) {
      setRefused('Enter the setup token')
      return
    }
    void run(async () => {
      await startSetup(value)
      setToken('')
    })
  }

  onSettled(() => {
    // The link from the terminal carries the token: no need to paste it.
    if (linked?.token && step() === 'token') start(linked.token)
  })

  const choose = async (access: (typeof ACCESS)[number]) => {
    setChoosing(access.id)
    await run(() => chooseAccess(access.id), access.next)
    setChoosing(undefined)
  }

  const ok: StateName = 'ok'
  const waiting: StateName = 'wait'

  return (
    <Switch
      fallback={<Page title="Set up Oore" meta={host()} state={line()} />}
    >
      <Match when={step() === 'token'}>
        <Page
          title="Set up Oore"
          meta={host()}
          state={line()}
          action={{
            verb: 'Continue',
            pending: pending(),
            onAct: () => start(token()),
          }}
        >
          <Section title="Setup token">
            <Row title="Make one in the terminal">
              <Copy value="oore setup token" label="Command" />
            </Row>
            <Field
              kind="secret"
              label="Token"
              value={token()}
              onChange={setToken}
            />
          </Section>
        </Page>
      </Match>
      <Match when={step() === 'access'}>
        <Page title="Set up Oore" meta={host()} state={line()}>
          <Section title="Who signs in">
            <For each={ACCESS}>
              {(access) => (
                <Row title={access.title} meta={access.meta}>
                  <Button
                    pending={choosing() === access.id}
                    onClick={() => void choose(access)}
                  >
                    Choose
                  </Button>
                </Row>
              )}
            </For>
          </Section>
        </Page>
      </Match>
      <Match when={step() === 'provider'}>
        <SetupProvider flow={flow} />
      </Match>
      <Match when={step() === 'proxy'}>
        <Page
          title="Set up Oore"
          meta={host()}
          state={line() ?? { is: waiting, text: 'Waiting for the terminal' }}
          menu={flow.back}
        >
          <Section title="In the terminal">
            <Row title="When oore setup pauses, run">
              <Copy value={PROXY_COMMAND} label="Command" />
            </Row>
          </Section>
        </Page>
      </Match>
      <Match when={step() === 'owner' && props.status}>
        {(status) => <SetupOwner flow={flow} status={status()} />}
      </Match>
      <Match when={step() === 'finish' && props.status}>
        {(status) => (
          <SetupFinish
            flow={flow}
            status={status()}
            onDone={() => setFinishedHere(true)}
          />
        )}
      </Match>
      <Match when={step() === 'done'}>
        <Page
          title="Set up Oore"
          meta={host()}
          state={
            finishedHere()
              ? {
                  is: ok,
                  text: 'Set up',
                  meta: 'oore setup carries on in the terminal',
                }
              : { is: ok, text: 'Already set up' }
          }
          action={
            session().token
              ? { verb: 'Open Oore', href: '/' }
              : { verb: 'Sign in', href: '/login' }
          }
        />
      </Match>
    </Switch>
  )
}
