// Signing in a device: someone ran `oore login`, and approves its code here.
import type { DeviceLoginRequestSummary } from '@oore/client/models'
import { getDeviceLoginOptions } from '@oore/client/solid-query'
import { useNavigate, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, Show } from 'solid-js'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { useDeviceDecision } from '../data/grant-actions'
import { deviceCode, isDeviceCode, outcome } from '../data/grants'
import { can } from '../data/permissions'
import { session } from '../data/session'
import { since } from '../data/time'
import { Empty, Field, Mono, Page, Row, Section, type StateName } from '../kit'
import { GrantReview, grantSaid } from './grant-screen'

const TITLE = 'Sign in a device'

export default function Device() {
  const [search] = useSearchParams()
  const code = () => deviceCode(String(search.code ?? ''))
  return (
    <Show
      when={can(session().role, 'api_tokens:write')}
      fallback={
        <Page title={TITLE}>
          <Empty title="Your role cannot sign in devices" />
        </Page>
      }
    >
      <Show when={isDeviceCode(code())} fallback={<CodeEntry />}>
        <Asked code={code()} />
      </Show>
    </Show>
  )
}

function CodeEntry(props: { missing?: boolean }) {
  const navigate = useNavigate()
  const [typed, setTyped] = createSignal('')
  const bad: StateName = 'bad'
  return (
    <Page
      title={TITLE}
      state={
        props.missing
          ? { is: bad, text: 'No device waits for that code' }
          : undefined
      }
      action={{
        verb: 'Continue',
        onAct: () => {
          if (isDeviceCode(typed())) navigate(`/device?code=${typed()}`)
        },
      }}
    >
      <Section title="Code from the device">
        <Field
          kind="code"
          label="Code"
          value={typed()}
          placeholder="XXXX-XXXX"
          onChange={(next) => setTyped(deviceCode(next))}
        />
      </Section>
    </Page>
  )
}

function Asked(props: { code: string }) {
  const request = useQuery(() =>
    spared(
      scoped(
        getDeviceLoginOptions({
          client: client(),
          path: { user_code: props.code },
        }),
      ),
    ),
  )
  // Nothing while the daemon is asked; no request when it knows no such code.
  const said = () => grantSaid(request.data)
  return (
    <Show when={said()}>
      {(answered) => (
        <Show when={answered().request} fallback={<CodeEntry missing />}>
          {(found) => (
            <Show
              when={outcome(found().status) === undefined}
              fallback={<Ended request={found()} />}
            >
              <Review request={found()} />
            </Show>
          )}
        </Show>
      )}
    </Show>
  )
}

const CRUMBS = [{ title: TITLE, href: '/device' }]

function Review(props: { request: DeviceLoginRequestSummary }) {
  const decide = useDeviceDecision(() => props.request.user_code)
  const send = (ask: Parameters<typeof decide.mutate>[0]) => {
    void decide.mutate(ask).catch(() => undefined)
  }
  return (
    <GrantReview
      crumbs={CRUMBS}
      clientName={props.request.client_name}
      meta="Wants to sign in as you"
      warning="Approve only a code you started"
      available={props.request.available_abilities}
      decide={decide}
      rows={
        <>
          <Row title="Code">
            <Mono>{props.request.user_code}</Mono>
          </Row>
          <Row title="Asked from">
            {props.request.requester_ip ?? 'Unknown address'}
          </Row>
          <Row title="Asked">{since(props.request.created_at)} ago</Row>
          <Show when={props.request.requester_user_agent}>
            {(agent) => (
              <Row title="Client">
                <Mono>{agent()}</Mono>
              </Row>
            )}
          </Show>
        </>
      }
      onApprove={(body) => send({ body })}
      onDeny={() => send({ deny: true })}
    />
  )
}

function Ended(props: { request: DeviceLoginRequestSummary }) {
  const how = () => outcome(props.request.status)
  const ok: StateName = 'ok'
  const bad: StateName = 'bad'
  const skip: StateName = 'skip'
  const state = () => {
    if (how() === 'given') {
      return { is: ok, text: 'Signed in', meta: 'Its token arrives in seconds' }
    }
    return how() === 'expired'
      ? { is: bad, text: 'This code expired' }
      : { is: skip, text: 'Denied' }
  }
  return (
    <Page
      title={props.request.client_name}
      crumbs={CRUMBS}
      state={state()}
      action={
        how() === 'given'
          ? { verb: 'API tokens', href: '/settings/api-tokens', plain: true }
          : { verb: 'Enter another code', href: '/device', plain: true }
      }
    />
  )
}
