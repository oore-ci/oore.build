// One call an agent is waiting to make: what it is, what it would send,
// and what it answered once it ran.
import type { ApprovalRequest } from '@oore/client/models'
import { getApprovalRequestOptions } from '@oore/client/solid-query'
import { useParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { Show } from 'solid-js'
import {
  abilityLabel,
  approvalState,
  isWaiting,
  jsonLines,
  ran,
  settled,
  statusLabel,
} from '../data/approvals'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { nowSeconds } from '../data/time'
import { Log, Page, type Act, type Fact, type MenuItem } from '../kit'
import { useDecision } from './approval-decision'

function ApprovalPage(props: { request: ApprovalRequest }) {
  const decision = useDecision()
  const request = () => props.request
  const decides = () => isWaiting(request()) && request().can_decide === true

  const facts = (): Array<Fact> => {
    const app = request().project_id
      ? links.app(request().project_id ?? '')
      : undefined
    return [
      { label: 'Needs', value: abilityLabel(request()) },
      { label: 'Token', value: request().token_name },
      { label: 'Owner', value: request().requested_by_email },
      ...(request().project_name
        ? [
            {
              label: 'App',
              value: app ? (
                <a href={app}>{request().project_name}</a>
              ) : (
                request().project_name
              ),
            },
          ]
        : []),
    ]
  }
  const action = (): Act | undefined =>
    decides()
      ? {
          verb: 'Approve',
          pending: decision.deciding() === request().id,
          onAct: () => void decision.settle(request(), true),
        }
      : undefined
  const menu = (): Array<MenuItem> =>
    decides()
      ? [{ title: 'Deny', onAct: () => void decision.settle(request(), false) }]
      : []
  const waitsFor = () =>
    isWaiting(request()) && !request().can_decide
      ? 'For someone who may do this'
      : settled(request(), nowSeconds())

  return (
    <Page
      title={request().summary}
      crumbs={[{ title: 'Approvals', href: links.approvals() }]}
      meta={`${request().method} ${request().path}`}
      state={{
        is: approvalState(request()),
        text: statusLabel(request()),
        meta: waitsFor(),
      }}
      facts={facts()}
      action={action()}
      menu={menu()}
    >
      <Show when={jsonLines(request().request_body).length > 0}>
        <Log
          of={`${request().id}:sends`}
          title="Sends"
          state="none"
          lines={jsonLines(request().request_body)}
        />
      </Show>
      <Show when={request().result}>
        {(result) => (
          <Log
            of={`${request().id}:answer`}
            title={`Answered HTTP ${result().status}`}
            state={ran(request()) ? 'ok' : 'bad'}
            lines={jsonLines(result().body)}
          />
        )}
      </Show>
    </Page>
  )
}

function Loaded(props: { approvalId: string }) {
  const found = useQuery(() =>
    scoped(
      getApprovalRequestOptions({
        client: client(),
        path: { approval_request_id: props.approvalId },
      }),
    ),
  )
  return (
    <Show when={found.data}>
      {(request) => <ApprovalPage request={request()} />}
    </Show>
  )
}

export default function ApprovalScreen() {
  const params = useParams()
  return (
    <Show when={params.approvalId} keyed>
      {(approvalId) => <Loaded approvalId={approvalId} />}
    </Show>
  )
}
