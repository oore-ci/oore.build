// General: who can reach this Oore and how they sign in, then what agents
// and AI may do.
import type {
  AiSettings,
  ExternalAccessNetworkSettings,
  ExternalAccessPreflightResponse,
  GetExternalAccessOidcResponse,
  InstancePreferences,
  TrustedProxySettingsPublic,
} from '@oore/client/models'
import {
  getAiSettingsOptions,
  getExternalAccessNetworkSettingsOptions,
  getExternalAccessOidcOptions,
  getExternalAccessPreflightOptions,
  getExternalAccessTrustedProxySettingsOptions,
  getInstancePreferencesOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import {
  aiUse,
  blockers,
  generalEdit,
  networkEdit,
  networkError,
  networkLine,
  PROVIDERS,
  SIGN_INS,
  signInEdit,
  signInError,
  signInLine,
  unsaved,
  type GeneralEdit,
  type NetworkEdit,
  type SignInEdit,
} from '../data/general'
import { useGeneralActions } from '../data/general-actions'
import { endSession, session } from '../data/session'
import {
  Bad,
  Field,
  Menu,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
  type Act,
} from '../kit'
import {
  useActionRunner,
  useSheetDraft,
  useUnsavedDraft,
} from './screen-helpers'

function GeneralPage(props: {
  preferences: InstancePreferences
  network: ExternalAccessNetworkSettings
  ai: AiSettings | undefined
  oidc: GetExternalAccessOidcResponse | undefined
  proxy: TrustedProxySettingsPublic | undefined
  preflight: ExternalAccessPreflightResponse | undefined
}) {
  const overlays = useOverlays()
  const runner = useActionRunner()
  const actions = useGeneralActions()
  const owner = () => session().role === 'owner'
  const remote = () => props.preferences.runtime_mode === 'remote'
  const stops = () => (remote() ? [] : blockers(props.preflight))

  const before = createMemo(() => generalEdit(props.preferences, props.ai))
  const address = createMemo(() => networkLine(props.network))
  const { now, set, discard } = useUnsavedDraft<GeneralEdit>(before)
  const changes = () => {
    const count = unsaved(before(), now())
    return count.preferences + count.ai
  }
  const send = () =>
    runner.run(
      async () => {
        await actions.save.mutate({
          preferences: props.preferences,
          before: before(),
          now: now(),
        })
        discard()
      },
      { done: 'Saved', failed: 'Could not save' },
    )

  const netSheet = useSheetDraft<NetworkEdit>(actions.network)
  const signInSheet = useSheetDraft<SignInEdit>(actions.signIn)
  const saveNetwork = async () => {
    const edit = netSheet.draft()
    if (!edit) return
    const wrong = networkError(edit)
    netSheet.setMissing(wrong)
    if (wrong) return
    try {
      await actions.network.mutate(edit)
      netSheet.close()
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const saveSignIn = async () => {
    const edit = signInSheet.draft()
    if (!edit) return
    const wrong = signInError(edit)
    signInSheet.setMissing(wrong)
    if (wrong) return
    try {
      await actions.signIn.mutate({ preferences: props.preferences, edit })
      signInSheet.close()
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const openNetwork = () => netSheet.open(networkEdit(props.network))
  const openSignIn = () =>
    signInSheet.open(
      signInEdit(props.preferences.remote_auth_mode, props.oidc, props.proxy),
    )
  const reach = () =>
    runner.confirmAndRun(
      {
        title: remote()
          ? 'Turn off external access?'
          : 'Turn on external access?',
        consequence: 'Everyone signs in again.',
        verb: remote() ? 'Turn off' : 'Turn on',
      },
      async () => {
        await actions.reach.mutate({
          preferences: props.preferences,
          mode: remote() ? 'local' : 'remote',
        })
        const { token } = session()
        if (token) endSession(token)
      },
      { failed: 'Could not change external access' },
    )
  const reaching = (): Act | undefined =>
    owner()
      ? { verb: remote() ? 'Turn off' : 'Turn on', onAct: () => void reach() }
      : undefined
  const edits = (title: string, onAct: () => void) =>
    owner() ? (
      <Menu label={`${title} actions`} items={[{ title: 'Edit', onAct }]} />
    ) : undefined

  return (
    <Page
      title="General"
      unsaved={{
        count: changes(),
        pending: actions.save.isPending,
        onDiscard: discard,
        onSave: () => void send(),
      }}
    >
      <Section
        title="External access"
        aside={owner() ? undefined : remote() ? 'On' : 'Off'}
        action={reaching()}
      >
        <Row title="Address" meta={address()}>
          {address() ? undefined : 'Not set'}
          {edits('Address', openNetwork)}
        </Row>
        <Row
          title="Sign-in"
          meta={signInLine(
            props.preferences.remote_auth_mode,
            props.oidc,
            props.proxy,
          )}
        >
          {edits('Sign-in', openSignIn)}
        </Row>
        <For each={stops()} keyed={(check) => check.id}>
          {(check) => (
            <Row state="bad" title={check().label}>
              <Bad>{check().message}</Bad>
            </Row>
          )}
        </For>
      </Section>
      <Section title="Automation">
        <Field
          kind="toggle"
          label="MCP server for agents"
          value={now().mcp}
          onChange={set('mcp')}
        />
        <Field
          kind="toggle"
          label="Pause builds on this Mac"
          value={now().paused}
          onChange={set('paused')}
        />
      </Section>
      <Show when={props.ai}>
        <Section title="AI explanations" aside={aiUse(props.ai)}>
          <Field
            kind="toggle"
            label="Explain failed builds"
            value={now().ai}
            onChange={set('ai')}
          />
          <Show when={now().ai}>
            <Field
              kind="select"
              label="Provider"
              value={now().provider}
              options={PROVIDERS}
              onChange={(next) => {
                const picked = PROVIDERS.find((each) => each.id === next)
                if (picked) set('provider')(picked.id)
              }}
            />
            <Show when={now().provider === 'openai_compatible'}>
              <Field
                kind="code"
                label="Base URL"
                value={now().baseUrl}
                onChange={set('baseUrl')}
              />
            </Show>
            <Field
              kind="code"
              label="Model"
              value={now().model}
              onChange={set('model')}
            />
            <Field
              kind="secret"
              label="API key"
              stored={props.ai?.has_api_key}
              value={now().key}
              onChange={set('key')}
            />
            <Field
              kind="toggle"
              label="Explain without being asked"
              value={now().auto}
              onChange={set('auto')}
            />
          </Show>
        </Section>
      </Show>
      <Sheet
        open={netSheet.isOpen()}
        title="Address"
        verb="Save"
        pending={actions.network.isPending}
        error={netSheet.error(actions.network, 'Could not save the address')}
        onClose={netSheet.close}
        onDone={() => void saveNetwork()}
      >
        <Field
          kind="code"
          label="Public URL"
          placeholder="https://ci.team.dev"
          value={netSheet.draft()?.publicUrl ?? ''}
          onChange={netSheet.field('publicUrl')}
        />
        <Field
          kind="code"
          label="Allowed origins"
          value={netSheet.draft()?.origins ?? ''}
          onChange={netSheet.field('origins')}
        />
        <Field
          kind="code"
          label="Downloads URL"
          value={netSheet.draft()?.artifactUrl ?? ''}
          onChange={netSheet.field('artifactUrl')}
        />
      </Sheet>
      <Sheet
        open={signInSheet.isOpen()}
        title="Sign-in"
        verb="Save"
        pending={actions.signIn.isPending}
        error={signInSheet.error(actions.signIn, 'Could not save sign-in')}
        onClose={signInSheet.close}
        onDone={() => void saveSignIn()}
      >
        <Field
          kind="select"
          label="People sign in with"
          value={signInSheet.draft()?.mode ?? 'oidc'}
          options={SIGN_INS}
          onChange={(next) => {
            const picked = SIGN_INS.find((each) => each.id === next)
            signInSheet.setMissing(undefined)
            if (picked) signInSheet.patch({ mode: picked.id })
          }}
        />
        <Show
          when={signInSheet.draft()?.mode === 'trusted_proxy'}
          fallback={
            <>
              <Field
                kind="code"
                label="Issuer URL"
                value={signInSheet.draft()?.issuer ?? ''}
                onChange={signInSheet.field('issuer')}
              />
              <Field
                kind="code"
                label="Client ID"
                value={signInSheet.draft()?.clientId ?? ''}
                onChange={signInSheet.field('clientId')}
              />
              <Field
                kind="secret"
                label="Client secret"
                stored={props.oidc?.has_client_secret}
                value={signInSheet.draft()?.clientSecret ?? ''}
                onChange={signInSheet.field('clientSecret')}
              />
            </>
          }
        >
          <Field
            kind="code"
            label="Email header"
            value={signInSheet.draft()?.header ?? ''}
            onChange={signInSheet.field('header')}
          />
          <Field
            kind="code"
            label="Proxy addresses"
            placeholder="10.0.0.0/8"
            value={signInSheet.draft()?.proxies ?? ''}
            onChange={signInSheet.field('proxies')}
          />
          <Field
            kind="secret"
            label="Shared secret"
            stored={props.proxy?.has_shared_secret}
            value={signInSheet.draft()?.sharedSecret ?? ''}
            onChange={signInSheet.field('sharedSecret')}
          />
        </Show>
      </Sheet>
    </Page>
  )
}

export default function General() {
  const preferences = useQuery(() =>
    scoped(getInstancePreferencesOptions({ client: client() })),
  )
  const network = useQuery(() =>
    scoped(getExternalAccessNetworkSettingsOptions({ client: client() })),
  )
  const ai = useQuery(() =>
    spared(scoped(getAiSettingsOptions({ client: client() }))),
  )
  const oidc = useQuery(() =>
    spared(scoped(getExternalAccessOidcOptions({ client: client() }))),
  )
  const proxy = useQuery(() =>
    spared(
      scoped(
        getExternalAccessTrustedProxySettingsOptions({ client: client() }),
      ),
    ),
  )
  const preflight = useQuery(() =>
    spared(scoped(getExternalAccessPreflightOptions({ client: client() }))),
  )
  // AI settings are optional; the page waits for them so its fields do not
  // jump, and opens without them when they fail.
  const loaded = () => {
    const first = preferences.data?.preferences
    const second = network.data?.settings
    const third = ai.data
    return first && second ? { first, second, third } : undefined
  }
  return (
    <Show when={loaded()}>
      {(all) => (
        <GeneralPage
          preferences={all().first}
          network={all().second}
          ai={all().third ?? undefined}
          oidc={answer(oidc)}
          proxy={answer(proxy)?.settings}
          preflight={answer(preflight)}
        />
      )}
    </Show>
  )
}
