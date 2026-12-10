// One notification channel: where it posts, what it sends, and how its
// recent deliveries went.
import type { NotificationChannel } from '@oore/client/models'
import {
  getNotificationChannelOptions,
  listNotificationDeliveriesOptions,
  listProjectsOptions,
} from '@oore/client/solid-query'
import { useNavigate, useParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { useChannelActions } from '../data/channel-actions'
import {
  deliveryLine,
  deliveryState,
  editChannel,
  eventsLine,
  eventTitle,
  kindTitle,
  target,
} from '../data/channels'
import { client } from '../data/client'
import { links } from '../data/links'
import { refusal } from '../data/refusal'
import { nowSeconds } from '../data/time'
import {
  Bad,
  Page,
  Row,
  Section,
  useOverlays,
  type Fact,
  type MenuItem,
} from '../kit'
import { ChannelSheet, useChannelSheet } from './channel-sheet'

function ChannelPage(props: { channel: NotificationChannel }) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const actions = useChannelActions()
  const sheet = useChannelSheet()
  const channel = () => props.channel
  const apps = useQuery(() =>
    spared(
      scoped(listProjectsOptions({ client: client(), query: { limit: 100 } })),
    ),
  )
  const sent = useQuery(() =>
    spared(
      scoped(
        listNotificationDeliveriesOptions({
          client: client(),
          path: { id: props.channel.id },
        }),
      ),
    ),
  )
  const deliveries = () => answer(sent)?.deliveries ?? []

  const facts = (): Array<Fact> => {
    const to = target(channel())
    const app = answer(apps)?.projects.find(
      (each) => each.id === channel().project_id,
    )
    return [
      ...(to ? [{ label: 'Posts to', value: to }] : []),
      { label: 'Sends', value: eventsLine(channel()) },
      ...(app
        ? [{ label: 'App', value: <a href={links.app(app.id)}>{app.name}</a> }]
        : []),
    ]
  }

  const test = async () => {
    try {
      const said = await actions.test.mutate(channel().id)
      overlays.notify(
        said.success ? 'Test sent' : (said.error ?? 'The test failed'),
      )
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not send the test'))
    }
  }
  const turn = async () => {
    try {
      await actions.turn.mutate(channel())
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not change the channel'))
    }
  }
  const remove = async () => {
    const yes = await overlays.confirm({
      title: `Delete ${channel().name}?`,
      consequence: 'Nothing is posted there any more.',
      verb: 'Delete channel',
    })
    if (!yes) return
    try {
      await actions.remove.mutate(channel().id)
      navigate(links.channels())
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not delete the channel'))
    }
  }
  const menu = (): Array<MenuItem> => [
    {
      title: 'Edit',
      onAct: () => sheet.open(editChannel(channel()), channel()),
    },
    {
      title: channel().enabled ? 'Turn off' : 'Turn on',
      onAct: () => void turn(),
    },
    { title: 'Delete channel', onAct: () => void remove() },
  ]

  return (
    <Page
      title={channel().name}
      crumbs={[{ title: 'Notifications', href: links.channels() }]}
      meta={kindTitle(channel().channel_type)}
      state={channel().enabled ? undefined : { is: 'skip', text: 'Turned off' }}
      facts={facts()}
      action={{ verb: 'Send test', onAct: () => void test() }}
      menu={menu()}
    >
      <Show when={channel().events.length > 1}>
        <Section title="Events" count={channel().events.length}>
          <For each={channel().events} keyed={(event) => event}>
            {(event) => <Row title={eventTitle(event())} />}
          </For>
        </Section>
      </Show>
      <Show when={deliveries().length > 0}>
        <Section title="Deliveries" count={deliveries().length}>
          <For each={deliveries()} keyed={(delivery) => delivery.id}>
            {(delivery) => {
              const href = () => {
                const buildId = delivery().build_id
                if (buildId) return links.build(buildId)
                const releaseId = delivery().release_id
                return releaseId ? links.release(releaseId) : undefined
              }
              return (
                <Row
                  state={deliveryState(delivery())}
                  title={eventTitle(delivery().event_type)}
                  meta={
                    delivery().last_error ? (
                      <Bad>{delivery().last_error}</Bad>
                    ) : undefined
                  }
                  href={href()}
                >
                  {deliveryLine(delivery(), nowSeconds())}
                </Row>
              )
            }}
          </For>
        </Section>
      </Show>
      <ChannelSheet sheet={sheet} />
    </Page>
  )
}

function Loaded(props: { channelId: string }) {
  const found = useQuery(() =>
    scoped(
      getNotificationChannelOptions({
        client: client(),
        path: { id: props.channelId },
      }),
    ),
  )
  return (
    <Show when={found.data}>
      {(said) => <ChannelPage channel={said().channel} />}
    </Show>
  )
}

export default function ChannelScreen() {
  const params = useParams()
  return (
    <Show when={params.channelId} keyed>
      {(channelId) => <Loaded channelId={channelId} />}
    </Show>
  )
}
