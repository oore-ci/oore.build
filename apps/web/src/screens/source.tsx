// One source: whether Oore can read it, the repositories it offers, and
// the ways to repair or disconnect it.
import type { IntegrationRepository } from '@oore/client/models'
import {
  getExternalAccessNetworkSettingsOptions,
  getIntegrationOptions,
  listRepositoriesOptions,
} from '@oore/client/solid-query'
import { useNavigate, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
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
import { DetailRoute } from './detail-route'
import { useActionRunner, useSheetDraft } from './screen-helpers'

const SHOWN = 50

function useSourceData(id: string) {
  const found = useQuery(() =>
    scoped(getIntegrationOptions({ client: client(), path: { id } })),
  )
  // A broken source cannot list its repositories; the page still opens.
  const listed = useQuery(() =>
    spared(
      scoped(
        listRepositoriesOptions({
          client: client(),
          path: { id },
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
  const data = createMemo(() => {
    const foundData = found.data
    return foundData
      ? {
          found: foundData,
          repositories: () => answer(listed)?.repositories ?? [],
          publicUrl: () => answer(network)?.settings.public_url,
        }
      : undefined
  })
  return {
    get data() {
      return data()
    },
  }
}

type SourceData = NonNullable<ReturnType<typeof useSourceData>['data']>

function SourcePage(props: { data: SourceData }) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const runner = useActionRunner()
  const actions = useSourceActions()
  const [search, setSearch] = useSearchParams()
  const found = () => props.data.found
  const source = () => found().integration
  const gitlab = () => source().provider === 'gitlab'
  const token = () => gitlab() && source().auth_mode === 'personal_token'
  const repositories = () => props.data.repositories()

  // GitLab and GitHub send people back here once they have said yes.
  onSettled(() => {
    if (search.gitlab !== 'success' && search.installed !== 'true') return
    overlays.notify(`${sourceName(source())} is connected`)
    setSearch(
      { gitlab: undefined, installed: undefined, integration_id: undefined },
      { replace: true },
    )
  })

  const facts = (): Array<Fact> => {
    const lastWebhook = found().last_webhook_at
    return [
      { label: 'Repositories', value: found().repository_count },
      ...(lastWebhook
        ? [
            {
              label: 'Last event',
              value: ago(nowSeconds() - lastWebhook),
            },
          ]
        : []),
    ]
  }

  const sheet = useSheetDraft<{ token: string }>(actions.replace)
  /** A webhook secret is shown once, right after it is made. */
  const [hook, setHook] = createSignal<{ name: string; secret: string }>()

  const openToken = () => sheet.open({ token: '' })

  const authorize = async () => {
    const said = await runner.run(
      () =>
        actions.authorize.mutate({
          integration_id: source().id,
          redirect_url: location.href,
        }),
      { failed: 'Could not start the authorization' },
    )
    if (said) location.assign(said.authorize_url)
  }
  const sync = () =>
    runner.run(() => actions.sync.mutate(source().id), {
      done: 'Repositories are up to date',
      failed: 'Could not sync the repositories',
    })
  const check = () =>
    runner.run(() => actions.check.mutate(source().id), {
      describe: (said) => tokenSaid(said.status),
      failed: 'Could not check the token',
    })
  const replace = async () => {
    const typed = sheet.draft()?.token.trim()
    if (!typed) return
    try {
      const said = await actions.replace.mutate({
        id: source().id,
        token: typed,
      })
      sheet.close()
      overlays.notify(tokenSaid(said.status))
    } catch {
      // The sheet stays open and says so.
    }
  }
  const disconnect = () =>
    runner.confirmAndRun(
      {
        title: `Disconnect ${sourceName(source())}?`,
        consequence: 'Apps that read code from it stop building.',
        verb: 'Disconnect',
      },
      async () => {
        await actions.disconnect.mutate(source().id)
        navigate(links.sources())
      },
      { failed: 'Could not disconnect the source' },
    )
  const newHook = async (repository: IntegrationRepository) => {
    const said = await runner.confirmAndRun(
      {
        title: `New webhook secret for ${repository.full_name}?`,
        consequence: 'The secret it has now stops working.',
        verb: 'Create secret',
      },
      () => actions.webhook.mutate(repository.id),
      { failed: 'Could not create the secret' },
    )
    if (said)
      setHook({ name: repository.full_name, secret: said.webhook_secret })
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
    const provider = manage(source(), found().installation_count)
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
                  endpoints(props.data.publicUrl(), session().instance.baseUrl)
                    .gitlabWebhook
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
        <Section title="Repositories" count={found().repository_count}>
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
        open={sheet.isOpen()}
        title="Replace token"
        verb="Save"
        pending={actions.replace.isPending}
        error={sheet.error(actions.replace, 'Could not save the token')}
        onClose={sheet.close}
        onDone={() => void replace()}
      >
        <Field
          kind="secret"
          label="Access token"
          value={sheet.draft()?.token ?? ''}
          onChange={sheet.field('token')}
        />
      </Sheet>
    </Page>
  )
}

export default function SourceScreen() {
  return (
    <DetailRoute param="integrationId" ask={useSourceData}>
      {(data) => <SourcePage data={data()} />}
    </DetailRoute>
  )
}
