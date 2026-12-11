// One notification channel: where it posts, what it sends, and how its
// recent deliveries went.
import type { NotificationDelivery } from '@oore/client/models'
import {
  getNotificationChannelOptions,
  listNotificationDeliveriesOptions,
  listProjectsOptions,
} from '@oore/client/solid-query'
import { useNavigate } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, For, Show } from 'solid-js'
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
import { nowSeconds } from '../data/time'
import { Bad, Page, Row, Section, type Fact, type MenuItem } from '../kit'
import { ChannelSheet, useChannelSheet } from './channel-sheet'
import { DetailRoute } from './detail-route'
import { useActionRunner } from './screen-helpers'

function useChannelData(channelId: string) {
  const found = useQuery(() =>
    scoped(
      getNotificationChannelOptions({
        client: client(),
        path: { id: channelId },
      }),
    ),
  )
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
          path: { id: channelId },
        }),
      ),
    ),
  )
  const data = createMemo(() => {
    const channel = found.data?.channel
    return channel
      ? {
          channel,
          apps: () => answer(apps)?.projects ?? [],
          deliveries: (): Array<NotificationDelivery> =>
            answer(sent)?.deliveries ?? [],
        }
      : undefined
  })
  return {
    get data() {
      return data()
    },
  }
}

type ChannelData = NonNullable<ReturnType<typeof useChannelData>['data']>

function ChannelPage(props: { data: ChannelData }) {
  const navigate = useNavigate()
  const runner = useActionRunner()
  const actions = useChannelActions()
  const sheet = useChannelSheet()
  const channel = () => props.data.channel
  const deliveries = () => props.data.deliveries()

  const facts = (): Array<Fact> => {
    const to = target(channel())
    const app = props.data
      .apps()
      .find((each) => each.id === channel().project_id)
    return [
      ...(to ? [{ label: 'Posts to', value: to }] : []),
      { label: 'Sends', value: eventsLine(channel()) },
      ...(app
        ? [{ label: 'App', value: <a href={links.app(app.id)}>{app.name}</a> }]
        : []),
    ]
  }

  const test = () =>
    runner.run(() => actions.test.mutate(channel().id), {
      describe: (said) =>
        said.success ? 'Test sent' : (said.error ?? 'The test failed'),
      failed: 'Could not send the test',
    })
  const turn = () =>
    runner.run(() => actions.turn.mutate(channel()), {
      failed: 'Could not change the channel',
    })
  const remove = () =>
    runner.confirmAndRun(
      {
        title: `Delete ${channel().name}?`,
        consequence: 'Nothing is posted there any more.',
        verb: 'Delete channel',
      },
      async () => {
        await actions.remove.mutate(channel().id)
        navigate(links.channels())
      },
      { failed: 'Could not delete the channel' },
    )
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

export default function ChannelScreen() {
  return (
    <DetailRoute param="channelId" ask={useChannelData}>
      {(data) => <ChannelPage data={data()} />}
    </DetailRoute>
  )
}
