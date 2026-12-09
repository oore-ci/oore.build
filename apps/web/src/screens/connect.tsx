// Connecting a chat app to Oore's MCP server: the app sends people here to
// approve it, and the browser goes back with the answer.
import type {
  McpOAuthDecision,
  McpOAuthRequestSummary,
} from '@oore/client/models'
import { getMcpOauthRequestOptions } from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, onSettled, Show, untrack } from 'solid-js'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { useAppDecision } from '../data/grant-actions'
import {
  askedFor,
  grantBody,
  newGrant,
  outcome,
  safeReturn,
  type GrantEdit,
} from '../data/grants'
import { can } from '../data/permissions'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { nowSeconds, since } from '../data/time'
import { Empty, Mono, Page, Row, Section, type StateName } from '../kit'
import { GrantFields } from './grant-fields'

const TITLE = 'Connect an app'
// The demo has no app to go back to.
const LEAVES = import.meta.env.VITE_DEMO_MODE !== 'true'

export default function Connect() {
  const [search] = useSearchParams()
  const request = () => String(search.request ?? '').trim()
  return (
    <Show
      when={can(session().role, 'api_tokens:write')}
      fallback={
        <Page title={TITLE}>
          <Empty title="Your role cannot connect apps" />
        </Page>
      }
    >
      <Show
        when={request()}
        fallback={
          <Page title={TITLE}>
            <Empty title="No app is waiting. Start from the app." />
          </Page>
        }
      >
        {(id) => <Asked request={id()} />}
      </Show>
    </Show>
  )
}

function Asked(props: { request: string }) {
  const asked = useQuery(() =>
    spared(
      scoped(
        getMcpOauthRequestOptions({
          client: client(),
          path: { request: props.request },
        }),
      ),
    ),
  )
  const [decision, setDecision] = createSignal<{
    decision: McpOAuthDecision
    app: string
  }>()
  // Nothing while the daemon is asked; no request when the link is unknown.
  const said = () =>
    asked.data === undefined ? undefined : { request: asked.data ?? undefined }
  return (
    <Show
      when={decision()}
      fallback={
        <Show when={said()}>
          {(answered) => (
            <Show
              when={answered().request}
              fallback={
                <Page title={TITLE}>
                  <Empty title="No app is waiting for this link" />
                </Page>
              }
            >
              {(found) => (
                <Show
                  when={outcome(found().status) === undefined}
                  fallback={<Ended request={found()} />}
                >
                  <Review
                    id={props.request}
                    request={found()}
                    onDecided={(made) =>
                      setDecision({
                        decision: made,
                        app: untrack(() => found().client_name),
                      })
                    }
                  />
                </Show>
              )}
            </Show>
          )}
        </Show>
      }
    >
      {(made) => <Leaving decision={made().decision} app={made().app} />}
    </Show>
  )
}

const CRUMBS = [{ title: TITLE }]

function Review(props: {
  id: string
  request: McpOAuthRequestSummary
  onDecided: (decision: McpOAuthDecision) => void
}) {
  const decide = useAppDecision(() => props.id)
  const [edit, setEdit] = createSignal<GrantEdit>(
    untrack(() =>
      newGrant(
        props.request.available_abilities,
        props.request.requested_abilities,
      ),
    ),
  )
  const bad: StateName = 'bad'
  const need: StateName = 'need'
  const send = async (approve: boolean) => {
    try {
      props.onDecided(
        await decide.mutate(
          approve
            ? {
                body: grantBody(
                  edit(),
                  props.request.available_abilities,
                  nowSeconds(),
                ),
              }
            : { deny: true },
        ),
      )
    } catch {
      // The refusal shows in the page's state line.
    }
  }
  return (
    <Page
      title={props.request.client_name}
      crumbs={CRUMBS}
      meta="Wants to use Oore as you"
      state={
        decide.isError
          ? { is: bad, text: refusal(decide.error, 'Could not answer that') }
          : {
              is: need,
              text: props.request.redirect_is_local
                ? 'Any program on this computer could ask this'
                : 'Approve only an app you just connected',
            }
      }
      action={{
        verb: 'Approve',
        pending: decide.isPending,
        onAct: () => void send(true),
      }}
      menu={[{ title: 'Deny', onAct: () => send(false) }]}
    >
      <Section title="Request">
        <Row title="App">
          <Mono>{props.request.client_id}</Mono>
        </Row>
        <Row title="Sends you back to">
          <Mono>{props.request.redirect_host}</Mono>
        </Row>
        <Show when={props.request.requested_abilities.length > 0}>
          <Row title="Asks for">
            {askedFor(props.request.requested_abilities)}
          </Row>
        </Show>
        <Row title="Asked from">
          {props.request.requester_ip ?? 'Unknown address'}
        </Row>
        <Row title="Asked">{since(props.request.created_at)} ago</Row>
      </Section>
      <Section title="Its token">
        <GrantFields
          edit={edit()}
          available={props.request.available_abilities}
          onChange={(next) => setEdit((now) => ({ ...now, ...next }))}
        />
      </Section>
    </Page>
  )
}

/** Shown while the browser goes back to the app. */
function Leaving(props: { decision: McpOAuthDecision; app: string }) {
  const safe = () => safeReturn(props.decision.redirect_to)
  onSettled(() => {
    if (safe() && LEAVES) location.assign(props.decision.redirect_to)
  })
  const ok: StateName = 'ok'
  const skip: StateName = 'skip'
  return (
    <Page
      title={props.app}
      crumbs={CRUMBS}
      state={
        props.decision.status === 'approved'
          ? { is: ok, text: 'Connected' }
          : { is: skip, text: 'Not connected' }
      }
      action={
        safe()
          ? { verb: 'Go back to the app', href: props.decision.redirect_to }
          : undefined
      }
    />
  )
}

function Ended(props: { request: McpOAuthRequestSummary }) {
  const how = () => outcome(props.request.status)
  const ok: StateName = 'ok'
  const bad: StateName = 'bad'
  const skip: StateName = 'skip'
  const state = () => {
    if (how() === 'given') return { is: ok, text: 'Connected' }
    return how() === 'expired'
      ? { is: bad, text: 'This link expired. Connect the app again.' }
      : { is: skip, text: 'Not connected' }
  }
  return (
    <Page
      title={props.request.client_name}
      crumbs={CRUMBS}
      state={state()}
      action={
        how() === 'given'
          ? { verb: 'API tokens', href: '/settings/api-tokens', plain: true }
          : undefined
      }
    />
  )
}
