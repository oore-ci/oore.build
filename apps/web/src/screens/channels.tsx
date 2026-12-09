// Notification channels: where Oore posts what happened.
import {
  listNotificationChannelsOptions,
  listProjectsOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { For } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { channelLine, newChannel } from '../data/channels'
import { client } from '../data/client'
import { links } from '../data/links'
import { Empty, Page, Row, Section } from '../kit'
import { ChannelSheet, useChannelSheet } from './channel-sheet'

export default function Channels() {
  const sheet = useChannelSheet()
  const listed = useQuery(() =>
    scoped(
      listNotificationChannelsOptions({
        client: client(),
        query: { limit: 100, sort: 'name', direction: 'asc' },
      }),
    ),
  )
  const apps = useQuery(() =>
    spared(
      scoped(listProjectsOptions({ client: client(), query: { limit: 100 } })),
    ),
  )
  const appName = (id: string | null | undefined) =>
    answer(apps)?.projects.find((app) => app.id === id)?.name
  const channels = () => listed.data?.channels ?? []

  return (
    <Page
      title="Notifications"
      action={{
        verb: 'Add channel',
        onAct: () => sheet.open(newChannel('slack')),
      }}
    >
      <Section title="Channels" count={channels().length}>
        <For
          each={channels()}
          keyed={(channel) => channel.id}
          fallback={<Empty title="No channels yet" />}
        >
          {(channel) => (
            <Row
              state={channel().enabled ? 'none' : 'skip'}
              title={channel().name}
              meta={channelLine(channel(), appName(channel().project_id))}
              href={links.channel(channel().id)}
            >
              {channel().enabled ? undefined : 'Off'}
            </Row>
          )}
        </For>
      </Section>
      <ChannelSheet sheet={sheet} />
    </Page>
  )
}
