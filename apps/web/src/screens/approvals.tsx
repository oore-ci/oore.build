// Calls from agents that wait for a person, then the ones already decided.
import type { ApprovalRequest } from '@oore/client/models'
import { listApprovalRequestsOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, For, Show } from 'solid-js'
import { approvalState, asker, decided, isWaiting } from '../data/approvals'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { nowSeconds, since } from '../data/time'
import { Button, Empty, Page, Row, Section } from '../kit'
import { useDecision } from './approval-decision'

const MOST = 100

export default function Approvals() {
  const listed = useQuery(() =>
    scoped(
      listApprovalRequestsOptions({ client: client(), query: { limit: MOST } }),
    ),
  )
  const decision = useDecision()
  const all = (): Array<ApprovalRequest> => listed.data?.approval_requests ?? []
  const waiting = createMemo(() => all().filter(isWaiting))
  const recent = createMemo(() =>
    all().filter((request) => !isWaiting(request)),
  )

  return (
    <Page title="Approvals">
      <Show
        when={all().length > 0}
        fallback={<Empty title="No agent has asked for approval" />}
      >
        <Show when={waiting().length > 0}>
          <Section title="Waiting" count={waiting().length}>
            <For each={waiting()} keyed={(request) => request.id}>
              {(request) => (
                <Row
                  state="need"
                  title={
                    <a href={links.approval(request().id)}>
                      {request().summary}
                    </a>
                  }
                  meta={`${asker(request())} · ${since(request().created_at)}`}
                >
                  <Show when={request().can_decide}>
                    <Button
                      onClick={() => void decision.settle(request(), false)}
                    >
                      Deny
                    </Button>
                    <Button
                      pending={decision.deciding() === request().id}
                      onClick={() => void decision.settle(request(), true)}
                    >
                      Approve
                    </Button>
                  </Show>
                </Row>
              )}
            </For>
          </Section>
        </Show>
        <Show when={recent().length > 0}>
          <Section title="Decided">
            <For each={recent()} keyed={(request) => request.id}>
              {(request) => (
                <Row
                  state={approvalState(request())}
                  title={request().summary}
                  meta={asker(request())}
                  href={links.approval(request().id)}
                >
                  {decided(request(), nowSeconds())}
                </Row>
              )}
            </For>
          </Section>
        </Show>
      </Show>
    </Page>
  )
}
