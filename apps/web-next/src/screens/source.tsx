// One source: whether Oore can read it, the repositories it offers, and
// the ways to repair or disconnect it.
import type {
  IntegrationDetailResponse,
  IntegrationRepository,
} from '@oore/client/models'
import {
  getExternalAccessNetworkSettingsOptions,
  getIntegrationOptions,
  listRepositoriesOptions,
} from '@oore/client/solid-query'
import { useNavigate, useParams, useSearchParams } from '@solidjs/router'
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
  manage,
  needsAuthorization,
  sourceLine,
  sourceName,
  sourceState,
  sourceTrouble,
  tokenSaid,
} from '../data/sources'
import { ago, nowSeconds } from '../data/time'
import {
  Copy,
  Field,
  Menu,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
  type Act,
  type Fact,
  type MenuItem,
} from '../kit'

const SHOWN = 50

function SourcePage(props: { found: IntegrationDetailResponse }) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const actions = useSourceActions()
  const [search, setSearch] = useSearchParams()
  const source = () => props.found.integration
  const gitlab = () => source().provider === 'gitlab'
  const token = () => gitlab() && source().auth_mode === 'personal_token'
  // A broken source cannot list its repositories; the page still opens.
  const listed = useQuery(() =>
    spared(
      scoped(
        listRepositoriesOptions({
          client: client(),
          path: { id: props.found.integration.id },
          query: { limit: SHOWN },
        }),
      ),
    ),
  )
  const network = useQuery(() =>
    spared(
      scoped(getExternalAccessNetworkSettingsOptions({ client: client() })),
    ),
  )
  const repositories = () => answer(listed)?.repositories ?? []

  // GitLab and GitHub send people back here once they have said yes.
  createEffect(
    () => search.gitlab === 'success' || search.installed === 'true',
    (came) => {
      if (!came) return
      overlays.notify(`${sourceName(source())} is connected`)
      setSearch(
        { gitlab: undefined, installed: undefined, integration_id: undefined },
        { replace: true },
      )
    },
  )

  const facts = (): Array<Fact> => [
    { label: 'Repositories', value: props.found.repository_count },
    ...(props.found.last_webhook_at
      ? [
          {
            label: 'Last event',
            value: ago(nowSeconds() - props.found.last_webhook_at),
          },
        ]
      : []),
  ]

  const [newToken, setNewToken] = createSignal<string>()
  /** A webhook secret is shown once, right after it is made. */
  const [hook, setHook] = createSignal<{ name: string; secret: string }>()

  const openToken = () => {
    actions.replace.reset()
    setNewToken('')
  }

  const authorize = async () => {
    try {
      const said = await actions.authorize.mutate({
        integration_id: source().id,
        redirect_url: location.href,
      })
      location.assign(said.authorize_url)
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not start the authorization'))
    }
  }
  const sync = async () => {
    try {
      await actions.sync.mutate(source().id)
      overlays.notify('Repositories are up to date')
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not sync the repositories'))
    }
  }
  const check = async () => {
    try {
      const said = await actions.check.mutate(source().id)
      overlays.notify(tokenSaid(said.status))
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not check the token'))
    }
  }
  const replace = async () => {
    const typed = newToken()?.trim()
    if (!typed) return
    try {
      const said = await actions.replace.mutate({
        id: source().id,
        token: typed,
      })
      setNewToken(undefined)
      overlays.notify(tokenSaid(said.status))
    } catch {
      // The sheet stays open and says so.
    }
  }
  const disconnect = async () => {
    const yes = await overlays.confirm({
      title: `Disconnect ${sourceName(source())}?`,
      consequence: 'Apps that read code from it stop building.',
      verb: 'Disconnect',
    })
    if (!yes) return
    try {
      await actions.disconnect.mutate(source().id)
      navigate(links.sources() ?? links.home())
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not disconnect the source'))
    }
  }
  const newHook = async (repository: IntegrationRepository) => {
    const yes = await overlays.confirm({
      title: `New webhook secret for ${repository.full_name}?`,
      consequence: 'The secret it has now stops working.',
      verb: 'Create secret',
    })
    if (!yes) return
    try {
      const said = await actions.webhook.mutate(repository.id)
      setHook({ name: repository.full_name, secret: said.webhook_secret })
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not create the secret'))
    }
  }

  const lead = (): Act | undefined => {
    if (needsAuthorization(source())) {
      return { verb: 'Authorize GitLab', onAct: () => void authorize() }
    }
    if (token() && source().status === 'error') {
      return { verb: 'Replace token', onAct: openToken }
    }
    return source().provider === 'local_git'
      ? undefined
      : { verb: 'Sync repositories', onAct: () => void sync() }
  }
  const menu = (): Array<MenuItem> => {
    const items: Array<MenuItem> = []
    if (token()) {
      items.push({ title: 'Check token', onAct: () => void check() })
      if (source().status !== 'error') {
        items.push({ title: 'Replace token', onAct: openToken })
      }
    }
    const provider = manage(source(), props.found.installation_count)
    if (provider) {
      items.push({
        title: provider.title,
        onAct: () => void window.open(provider.href, '_blank', 'noopener'),
      })
    }
    items.push({ title: 'Disconnect', onAct: () => void disconnect() })
    return items
  }
  const trouble = () => sourceTrouble(source())

  return (
    <Page
      title={sourceName(source())}
      crumbs={[{ title: 'Sources', href: links.sources() }]}
      meta={sourceLine(source())}
      state={
        trouble()
          ? { is: sourceState(source()), text: trouble() ?? '' }
          : undefined
      }
      facts={facts()}
      action={lead()}
      menu={menu()}
    >
      <Show when={hook()}>
        {(made) => (
          <Section
            title={`Webhook for ${made().name}`}
            action={{ verb: 'Done', onAct: () => setHook(undefined) }}
          >
            <Row title="URL">
              <Copy
                value={
                  endpoints(
                    answer(network)?.settings.public_url,
                    session().instance.baseUrl,
                  ).gitlabWebhook
                }
                label="URL"
              />
            </Row>
            <Row state="need" title="Secret token">
              <Copy value={made().secret} label="Secret" />
            </Row>
          </Section>
        )}
      </Show>
      <Show when={repositories().length > 0}>
        <Section title="Repositories" count={props.found.repository_count}>
          <For each={repositories()} keyed={(repository) => repository.id}>
            {(repository) => (
              <Row
                title={repository().full_name}
                meta={repository().default_branch ?? undefined}
              >
                {repository().is_private ? 'Private' : undefined}
                <Show when={token()}>
                  <Menu
                    label={`${repository().full_name} actions`}
                    items={[
                      {
                        title: 'New webhook secret',
                        onAct: () => void newHook(repository()),
                      },
                    ]}
                  />
                </Show>
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Sheet
        open={newToken() !== undefined}
        title="Replace token"
        verb="Save"
        pending={actions.replace.isPending}
        error={
          actions.replace.isError
            ? refusal(actions.replace.error, 'Could not save the token')
            : undefined
        }
        onClose={() => setNewToken(undefined)}
        onDone={() => void replace()}
      >
        <Field
          kind="secret"
          label="Access token"
          value={newToken() ?? ''}
          onChange={setNewToken}
        />
      </Sheet>
    </Page>
  )
}

function Loaded(props: { sourceId: string }) {
  const found = useQuery(() =>
    scoped(
      getIntegrationOptions({ client: client(), path: { id: props.sourceId } }),
    ),
  )
  return (
    <Show when={found.data}>{(said) => <SourcePage found={said()} />}</Show>
  )
}

export default function SourceScreen() {
  const params = useParams()
  return (
    <Show when={params.integrationId} keyed>
      {(sourceId) => <Loaded sourceId={sourceId} />}
    </Show>
  )
}
