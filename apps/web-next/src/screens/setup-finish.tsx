// First setup: what was chosen, and the step that locks it in.
import type { SetupStatus } from '@oore/client/models'
import { Show } from 'solid-js'
import { accessOf, accessTitle } from '../data/setup'
import { finishSetup } from '../data/setup-actions'
import { useStoredSetup } from '../data/use-setup'
import { Mono, Page, Row, Section } from '../kit'
import type { SetupFlow } from './setup'

export default function SetupFinish(props: {
  flow: SetupFlow
  status: SetupStatus
  onDone: () => void
}) {
  const stored = useStoredSetup()
  const access = () => accessOf(props.status)
  const finish = async () => {
    await finishSetup()
    props.onDone()
  }
  return (
    <Page
      title="Set up Oore"
      meta={props.flow.host()}
      state={props.flow.line()}
      action={{
        verb: 'Finish setup',
        pending: props.flow.pending(),
        onAct: () => void props.flow.run(finish),
      }}
    >
      <Section title="Chosen">
        <Row title="Who signs in">{accessTitle(access())}</Row>
        <Show when={stored()?.owner_email}>
          {(owner) => <Row title="Owner">{owner()}</Row>}
        </Show>
        <Show when={access() === 'oidc' && stored()?.issuer_url}>
          {(issuer) => (
            <Row title="Identity provider">
              <Mono>{issuer()}</Mono>
            </Row>
          )}
        </Show>
        <Row title="Instance">
          <Mono>{props.status.instance_id}</Mono>
        </Row>
      </Section>
    </Page>
  )
}
