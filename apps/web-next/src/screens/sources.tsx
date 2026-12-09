// Sources: where Oore reads code from, and the form that connects one.
import {
  getExternalAccessNetworkSettingsOptions,
  getInstancePreferencesOptions,
  listIntegrationsOptions,
} from '@oore/client/solid-query'
import { useNavigate, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createEffect, createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { useSourceActions } from '../data/source-actions'
import {
  endpoints,
  gitlabBody,
  KINDS,
  newSource,
  SIGN_INS,
  sourceError,
  sourceKind,
  sourceLine,
  sourceName,
  sourceState,
  sourceTrouble,
  type SourceEdit,
} from '../data/sources'
import {
  Bad,
  Copy,
  Empty,
  Field,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
} from '../kit'

export default function Sources() {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const actions = useSourceActions()
  const [search, setSearch] = useSearchParams()
  const listed = useQuery(() =>
    scoped(
      listIntegrationsOptions({
        client: client(),
        query: { limit: 100, sort: 'name', direction: 'asc' },
      }),
    ),
  )
  const preferences = useQuery(() =>
    spared(scoped(getInstancePreferencesOptions({ client: client() }))),
  )
  const network = useQuery(() =>
    spared(
      scoped(getExternalAccessNetworkSettingsOptions({ client: client() })),
    ),
  )
  const remote = () =>
    answer(preferences)?.preferences.runtime_mode === 'remote'
  const urls = () =>
    endpoints(answer(network)?.settings.public_url, session().instance.baseUrl)
  const sources = () => listed.data?.integrations ?? []

  // GitHub sends people back here once the app is installed.
  createEffect(
    () => search.github,
    (came) => {
      if (came !== 'success') return
      overlays.notify('GitHub is connected')
      setSearch(
        { github: undefined, integration_id: undefined },
        { replace: true },
      )
    },
  )

  const [edit, setEdit] = createSignal<SourceEdit>()
  const [missing, setMissing] = createSignal<string>()
  const change = (next: Partial<SourceEdit>) => {
    setMissing(undefined)
    setEdit((now) => (now ? { ...now, ...next } : now))
  }
  const asked = () => {
    const kind = edit()?.kind
    if (kind === 'github') return actions.github
    return kind === 'gitlab' ? actions.gitlab : actions.folder
  }
  const open = () => {
    actions.github.reset()
    actions.gitlab.reset()
    actions.folder.reset()
    setMissing(undefined)
    setEdit(newSource('github'))
  }
  const connect = async () => {
    const now = edit()
    if (!now) return
    const stops = sourceError(now, remote())
    setMissing(stops)
    if (stops) return
    try {
      if (now.kind === 'github') {
        const said = await actions.github.mutate({
          webhook_url: urls().githubWebhook,
          redirect_url: `${location.origin}${links.sources() ?? ''}`,
        })
        location.assign(said.create_url)
        return
      }
      if (now.kind === 'gitlab') {
        const said = await actions.gitlab.mutate(gitlabBody(now))
        setEdit(undefined)
        navigate(links.source(said.integration.id) ?? links.home())
        return
      }
      await actions.folder.mutate({
        repository_path: now.path.trim(),
        display_name: now.name.trim() || undefined,
      })
      setEdit(undefined)
      overlays.notify('Folder added')
    } catch {
      // The sheet stays open and says so.
    }
  }

  return (
    <Page title="Sources" action={{ verb: 'Connect source', onAct: open }}>
      <Section title="Connected" count={sources().length}>
        <For
          each={sources()}
          keyed={(source) => source.id}
          fallback={<Empty title="No sources yet" />}
        >
          {(source) => (
            <Row
              state={sourceState(source())}
              title={sourceName(source())}
              meta={sourceLine(source())}
              href={links.source(source().id)}
            >
              <Show when={source().status === 'error'}>
                <Bad>{sourceTrouble(source())}</Bad>
              </Show>
              <Show when={source().status === 'inactive'}>
                {sourceTrouble(source())}
              </Show>
            </Row>
          )}
        </For>
      </Section>
      <Sheet
        open={edit() !== undefined}
        title="Connect source"
        verb={edit()?.kind === 'github' ? 'Continue on GitHub' : 'Connect'}
        pending={asked().isPending}
        error={
          missing() ??
          (asked().isError
            ? refusal(asked().error, 'Could not connect the source')
            : undefined)
        }
        onClose={() => setEdit(undefined)}
        onDone={() => void connect()}
      >
        <Field
          kind="select"
          label="Kind"
          value={edit()?.kind ?? 'github'}
          options={KINDS}
          onChange={(next) => {
            const kind = sourceKind(next)
            if (kind) change({ kind })
          }}
        />
        <Show when={edit()?.kind === 'gitlab'}>
          <Field
            kind="text"
            label="Host"
            value={edit()?.host ?? ''}
            onChange={(host) => change({ host })}
          />
          <Field
            kind="select"
            label="Sign in with"
            value={edit()?.signIn ?? 'personal_token'}
            options={SIGN_INS}
            onChange={(signIn) => change({ signIn })}
          />
          <Show
            when={edit()?.signIn === 'oauth_app'}
            fallback={
              <Field
                kind="secret"
                label="Access token"
                value={edit()?.token ?? ''}
                onChange={(token) => change({ token })}
              />
            }
          >
            <Row title="Callback URL">
              <Copy value={urls().gitlabCallback} label="Callback URL" />
            </Row>
            <Field
              kind="code"
              label="Application ID"
              value={edit()?.clientId ?? ''}
              onChange={(clientId) => change({ clientId })}
            />
            <Field
              kind="secret"
              label="Secret"
              value={edit()?.clientSecret ?? ''}
              onChange={(clientSecret) => change({ clientSecret })}
            />
          </Show>
        </Show>
        <Show when={edit()?.kind === 'local_git'}>
          <Field
            kind="code"
            label="Folder"
            placeholder="/Users/you/code/app"
            value={edit()?.path ?? ''}
            onChange={(path) => change({ path })}
          />
          <Field
            kind="text"
            label="Name"
            value={edit()?.name ?? ''}
            onChange={(name) => change({ name })}
          />
        </Show>
      </Sheet>
    </Page>
  )
}
