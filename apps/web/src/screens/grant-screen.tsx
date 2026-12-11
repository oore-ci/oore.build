// Shared review scaffold for device login and app connection approvals.
import type {
  ApproveDeviceLoginRequest,
  TokenAbility,
} from '@oore/client/models'
import type { JSX } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { grantBody, newGrant, type GrantEdit } from '../data/grants'
import { refusal } from '../data/refusal'
import { nowSeconds } from '../data/time'
import { Page, Section, type Crumb, type StateName } from '../kit'
import { GrantFields } from './grant-fields'
import type { SheetMutationState } from './screen-helpers'

export function grantSaid<Request>(
  data: Request | null | undefined,
): { request: Request | undefined } | undefined {
  return data === undefined ? undefined : { request: data ?? undefined }
}

export function GrantReview(props: {
  crumbs: Array<Crumb>
  clientName: string
  meta: string
  warning: string
  available: Array<TokenAbility>
  requested?: Array<TokenAbility>
  decide: SheetMutationState & { isPending: boolean }
  rows: JSX.Element
  onApprove: (body: ApproveDeviceLoginRequest) => void
  onDeny: () => void
}) {
  const [edit, setEdit] = createSignal<GrantEdit>(() =>
    newGrant(props.available, props.requested),
  )
  const bad: StateName = 'bad'
  const need: StateName = 'need'
  return (
    <Page
      title={props.clientName}
      crumbs={props.crumbs}
      meta={props.meta}
      state={
        props.decide.isError
          ? {
              is: bad,
              text: refusal(props.decide.error, 'Could not answer that'),
            }
          : { is: need, text: props.warning }
      }
      action={{
        verb: 'Approve',
        pending: props.decide.isPending,
        onAct: () =>
          props.onApprove(grantBody(edit(), props.available, nowSeconds())),
      }}
      menu={[{ title: 'Deny', onAct: () => props.onDeny() }]}
    >
      <Section title="Request">{props.rows}</Section>
      <Section title="Its token">
        <GrantFields
          edit={edit()}
          available={props.available}
          onChange={(next) => setEdit((now) => ({ ...now, ...next }))}
        />
      </Section>
    </Page>
  )
}
