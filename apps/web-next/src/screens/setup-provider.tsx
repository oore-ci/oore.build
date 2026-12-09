// First setup, for a team: the identity provider people sign in with.
import type { SetupSummaryResponse } from '@oore/client/models'
import { createSignal, Show, untrack } from 'solid-js'
import {
  guideFor,
  provider,
  providerAsk,
  providerOf,
  PROVIDERS,
} from '../data/setup'
import { saveProvider } from '../data/setup-actions'
import { useStoredSetup } from '../data/use-setup'
import { Copy, Field, Page, Row, Section } from '../kit'
import type { SetupFlow } from './setup'

export default function SetupProvider(props: { flow: SetupFlow }) {
  const stored = useStoredSetup()
  // The form starts from what is stored, so it waits to hear what that is.
  const said = () => {
    const summary = stored()
    return summary === undefined ? undefined : { summary: summary ?? undefined }
  }
  return (
    <Show
      when={said()}
      fallback={<Page title="Set up Oore" meta={props.flow.host()} />}
    >
      {(answered) => (
        <ProviderPage flow={props.flow} saved={answered().summary} />
      )}
    </Show>
  )
}

function ProviderPage(props: {
  flow: SetupFlow
  saved: SetupSummaryResponse | undefined
}) {
  // What was stored when the form opened; typing takes over from there.
  const before = untrack(() => ({
    issuer: props.saved?.issuer_url ?? '',
    clientId: props.saved?.client_id ?? '',
  }))
  const [chosen, setChosen] = createSignal(
    before.issuer ? providerOf(before.issuer) : 'google',
  )
  const [issuer, setIssuer] = createSignal(
    before.issuer || (provider('google')?.issuer ?? ''),
  )
  const [clientId, setClientId] = createSignal(before.clientId)
  const [secret, setSecret] = createSignal('')
  const [dropSecret, setDropSecret] = createSignal(false)
  const stored = () => props.saved?.has_client_secret === true

  const choose = (id: string) => {
    setChosen(id)
    setIssuer(provider(id)?.issuer ?? '')
  }
  const save = () => {
    const ask = providerAsk(
      {
        issuer: issuer(),
        clientId: clientId(),
        secret: secret(),
        dropSecret: dropSecret(),
      },
      props.saved,
    )
    if ('refused' in ask) {
      props.flow.refuse(ask.refused)
      return
    }
    void props.flow.run(() => saveProvider(ask.body), 'owner')
  }

  return (
    <Page
      title="Set up Oore"
      meta={props.flow.host()}
      state={props.flow.line()}
      action={{
        verb: 'Continue',
        pending: props.flow.pending(),
        onAct: save,
      }}
      menu={[
        {
          title: 'Setup guide',
          onAct: () => {
            open(guideFor(chosen()), '_blank', 'noopener')
          },
        },
        ...props.flow.back,
      ]}
    >
      <Section title="Identity provider">
        <Row title="Redirect URI">
          <Copy
            value={`${location.origin}/auth/callback`}
            label="Redirect URI"
          />
        </Row>
        <Field
          kind="select"
          label="Provider"
          value={chosen()}
          options={PROVIDERS}
          onChange={choose}
        />
        <Show when={!provider(chosen())?.issuer}>
          <Field
            kind="text"
            label="Issuer"
            value={issuer()}
            placeholder={provider(chosen())?.example}
            onChange={setIssuer}
          />
        </Show>
        <Field
          kind="text"
          label="Client ID"
          value={clientId()}
          onChange={setClientId}
        />
        <Show when={!dropSecret()}>
          <Field
            kind="secret"
            label="Client secret"
            value={secret()}
            stored={stored()}
            onChange={setSecret}
          />
        </Show>
        <Show when={stored()}>
          <Field
            kind="toggle"
            label="Public client, no secret"
            value={dropSecret()}
            onChange={setDropSecret}
          />
        </Show>
      </Section>
    </Page>
  )
}
