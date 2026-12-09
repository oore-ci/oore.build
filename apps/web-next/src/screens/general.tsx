// General: who can reach this Oore and how they sign in, then what agents
// and AI may do.
import type {
  AiSettings,
  ExternalAccessNetworkSettings,
  InstancePreferences,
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
import { createSignal, For, Show } from 'solid-js'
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
import { refusal } from '../data/refusal'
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

function GeneralPage(props: {
  preferences: InstancePreferences
  network: ExternalAccessNetworkSettings
  ai: AiSettings | undefined
}) {
  const overlays = useOverlays()
  const actions = useGeneralActions()
  const owner = () => session().role === 'owner'
  const remote = () => props.preferences.runtime_mode === 'remote'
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
  const stops = () => (remote() ? [] : blockers(answer(preflight)))

  const before = () => generalEdit(props.preferences, props.ai)
  const [typed, setTyped] = createSignal<GeneralEdit>()
  const now = () => typed() ?? before()
  const set = <Key extends keyof GeneralEdit>(key: Key) => {
    return (value: GeneralEdit[Key]) => setTyped({ ...now(), [key]: value })
  }
  const changes = () => {
    const count = unsaved(before(), now())
    return count.preferences + count.ai
  }
  const send = async () => {
    try {
      await actions.save.mutate({
        preferences: props.preferences,
        before: before(),
        now: now(),
      })
      setTyped(undefined)
      overlays.notify('Saved')
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not save'))
    }
  }

  const [network, setNetwork] = createSignal<NetworkEdit>()
  const [signIn, setSignIn] = createSignal<SignInEdit>()
  const [missing, setMissing] = createSignal<string>()
  const saveNetwork = async () => {
    const edit = network()
    if (!edit) return
    const wrong = networkError(edit)
    setMissing(wrong)
    if (wrong) return
    try {
      await actions.network.mutate(edit)
      setNetwork(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const saveSignIn = async () => {
    const edit = signIn()
    if (!edit) return
    const wrong = signInError(edit)
    setMissing(wrong)
    if (wrong) return
    try {
      await actions.signIn.mutate({ preferences: props.preferences, edit })
      setSignIn(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const openNetwork = () => {
    actions.network.reset()
    setMissing(undefined)
    setNetwork(networkEdit(props.network))
  }
  const openSignIn = () => {
    actions.signIn.reset()
    setMissing(undefined)
    setSignIn(
      signInEdit(
        props.preferences.remote_auth_mode,
        answer(oidc),
        answer(proxy)?.settings,
      ),
    )
  }
  const reach = async () => {
    const yes = await overlays.confirm({
      title: remote()
        ? 'Turn off external access?'
        : 'Turn on external access?',
      consequence: 'Everyone signs in again.',
      verb: remote() ? 'Turn off' : 'Turn on',
    })
    if (!yes) return
    try {
      await actions.reach.mutate({
        preferences: props.preferences,
        mode: remote() ? 'local' : 'remote',
      })
      const { token } = session()
      if (token) endSession(token)
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not change external access'))
    }
  }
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
        onDiscard: () => setTyped(undefined),
        onSave: () => void send(),
      }}
    >
      <Section
        title="External access"
        aside={owner() ? undefined : remote() ? 'On' : 'Off'}
        action={reaching()}
      >
        <Row title="Address" meta={networkLine(props.network)}>
          {networkLine(props.network) ? undefined : 'Not set'}
          {edits('Address', openNetwork)}
        </Row>
        <Row
          title="Sign-in"
          meta={signInLine(
            props.preferences.remote_auth_mode,
            answer(oidc),
            answer(proxy)?.settings,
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
        open={network() !== undefined}
        title="Address"
        verb="Save"
        pending={actions.network.isPending}
        error={
          missing() ??
          (actions.network.isError
            ? refusal(actions.network.error, 'Could not save the address')
            : undefined)
        }
        onClose={() => setNetwork(undefined)}
        onDone={() => void saveNetwork()}
      >
        <Field
          kind="code"
          label="Public URL"
          placeholder="https://ci.team.dev"
          value={network()?.publicUrl ?? ''}
          onChange={(publicUrl) => {
            setMissing(undefined)
            setNetwork((edit) => (edit ? { ...edit, publicUrl } : edit))
          }}
        />
        <Field
          kind="code"
          label="Allowed origins"
          value={network()?.origins ?? ''}
          onChange={(origins) => {
            setMissing(undefined)
            setNetwork((edit) => (edit ? { ...edit, origins } : edit))
          }}
        />
        <Field
          kind="code"
          label="Downloads URL"
          value={network()?.artifactUrl ?? ''}
          onChange={(artifactUrl) =>
            setNetwork((edit) => (edit ? { ...edit, artifactUrl } : edit))
          }
        />
      </Sheet>
      <Sheet
        open={signIn() !== undefined}
        title="Sign-in"
        verb="Save"
        pending={actions.signIn.isPending}
        error={
          missing() ??
          (actions.signIn.isError
            ? refusal(actions.signIn.error, 'Could not save sign-in')
            : undefined)
        }
        onClose={() => setSignIn(undefined)}
        onDone={() => void saveSignIn()}
      >
        <Field
          kind="select"
          label="People sign in with"
          value={signIn()?.mode ?? 'oidc'}
          options={SIGN_INS}
          onChange={(next) => {
            const picked = SIGN_INS.find((each) => each.id === next)
            setMissing(undefined)
            if (picked) {
              setSignIn((edit) => (edit ? { ...edit, mode: picked.id } : edit))
            }
          }}
        />
        <Show
          when={signIn()?.mode === 'trusted_proxy'}
          fallback={
            <>
              <Field
                kind="code"
                label="Issuer URL"
                value={signIn()?.issuer ?? ''}
                onChange={(issuer) =>
                  setSignIn((edit) => (edit ? { ...edit, issuer } : edit))
                }
              />
              <Field
                kind="code"
                label="Client ID"
                value={signIn()?.clientId ?? ''}
                onChange={(clientId) =>
                  setSignIn((edit) => (edit ? { ...edit, clientId } : edit))
                }
              />
              <Field
                kind="secret"
                label="Client secret"
                stored={answer(oidc)?.has_client_secret}
                value={signIn()?.clientSecret ?? ''}
                onChange={(clientSecret) =>
                  setSignIn((edit) => (edit ? { ...edit, clientSecret } : edit))
                }
              />
            </>
          }
        >
          <Field
            kind="code"
            label="Email header"
            value={signIn()?.header ?? ''}
            onChange={(header) =>
              setSignIn((edit) => (edit ? { ...edit, header } : edit))
            }
          />
          <Field
            kind="code"
            label="Proxy addresses"
            placeholder="10.0.0.0/8"
            value={signIn()?.proxies ?? ''}
            onChange={(proxies) =>
              setSignIn((edit) => (edit ? { ...edit, proxies } : edit))
            }
          />
          <Field
            kind="secret"
            label="Shared secret"
            stored={answer(proxy)?.settings.has_shared_secret}
            value={signIn()?.sharedSecret ?? ''}
            onChange={(sharedSecret) =>
              setSignIn((edit) => (edit ? { ...edit, sharedSecret } : edit))
            }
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
        />
      )}
    </Show>
  )
}
