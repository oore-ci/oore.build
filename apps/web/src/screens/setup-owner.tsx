// First setup: the owner, proved the way this Oore will sign people in.
import type { SetupStatus } from '@oore/client/models'
import { createSignal, Match, Show, Switch } from 'solid-js'
import { accessOf, ownerLabel } from '../data/setup'
import {
  claimProxyOwner,
  createLocalOwner,
  proveOwner,
} from '../data/setup-actions'
import { useStoredSetup } from '../data/use-setup'
import { Field, Mono, Page, Row, Section } from '../kit'
import type { SetupFlow } from './setup'

export default function SetupOwner(props: {
  flow: SetupFlow
  status: SetupStatus
}) {
  const access = () => accessOf(props.status)
  const [email, setEmail] = createSignal('owner@local')

  const create = () => {
    const label = ownerLabel(email())
    if (!label) {
      props.flow.refuse('Enter a label such as owner@local')
      return
    }
    void props.flow.run(() => createLocalOwner(label))
  }

  return (
    <Switch>
      <Match when={access() === 'local'}>
        <Page
          title="Set up Oore"
          meta={props.flow.host()}
          state={props.flow.line()}
          action={{
            verb: 'Create owner',
            pending: props.flow.pending(),
            onAct: create,
          }}
          menu={props.flow.back}
        >
          <Section title="Owner">
            <Field
              kind="text"
              label="Email"
              value={email()}
              onChange={setEmail}
            />
          </Section>
        </Page>
      </Match>
      <Match when={access() === 'oidc'}>
        <Page
          title="Set up Oore"
          meta={props.flow.host()}
          state={props.flow.line()}
          action={{
            verb: 'Sign in as owner',
            pending: props.flow.pending(),
            onAct: () => void props.flow.run(proveOwner),
          }}
          menu={[
            {
              title: 'Change identity provider',
              onAct: () => {
                props.flow.show('provider')
              },
            },
            ...props.flow.back,
          ]}
        >
          <Provider />
        </Page>
      </Match>
      <Match when={access() === 'trusted_proxy'}>
        <Page
          title="Set up Oore"
          meta={props.flow.host()}
          state={props.flow.line()}
          action={{
            verb: 'Confirm owner',
            pending: props.flow.pending(),
            onAct: () => void props.flow.run(claimProxyOwner),
          }}
          menu={props.flow.back}
        >
          <Section title="Owner">
            <Row title="Whoever the proxy signed in" />
          </Section>
        </Page>
      </Match>
    </Switch>
  )
}

/** The provider the owner is about to sign in with. */
function Provider() {
  const saved = useStoredSetup()
  return (
    <Show when={saved()?.issuer_url}>
      {(issuer) => (
        <Section title="Identity provider">
          <Row title={<Mono>{issuer()}</Mono>} meta={saved()?.client_id} />
        </Section>
      )}
    </Show>
  )
}
