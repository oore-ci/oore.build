// Every build, newest first: what is moving, then what finished.
import type { Build } from '@oore/client/models'
import {
  getBuildInsightsOptions,
  listBuildsOptions,
} from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQueries, useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { isGoing, movingFirst, workload } from '../data/builds'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { answer } from '../data/answer'
import { Button, Empty, Page, Row, Section, Tabs } from '../kit'
import { BuildRow } from './build-row'

const PAGE = 50

interface Filter {
  status?: string
  mine?: boolean
}

const filters = {
  all: {},
  going: { status: 'queued,scheduled,assigned,running' },
  failed: { status: 'failed,timed_out' },
  mine: { mine: true },
} satisfies Record<string, Filter>

type Show = keyof typeof filters

function isShow(value: string | undefined): value is Show {
  return value !== undefined && value in filters
}

function BuildList(props: { filter: Filter; nothing: string }) {
  const [pages, setPages] = createSignal(1)
  const asked = useQueries(() => ({
    queries: Array.from({ length: pages() }, (_, page) =>
      scoped(
        listBuildsOptions({
          client: client(),
          query: { ...props.filter, limit: PAGE, offset: page * PAGE },
        }),
      ),
    ),
  }))
  // The first page is waited for; later ones join the list as they land.
  const builds = createMemo(() =>
    asked.flatMap((page, index): Array<Build> => {
      if (index === 0) return page.data?.builds ?? []
      return page.isSuccess ? page.data.builds : []
    }),
  )
  const total = () => asked[0]?.data?.total ?? 0
  const loadingMore = () =>
    asked.some((page, index) => index > 0 && page.isPending)
  const moving = () => movingFirst(builds())
  const finished = () => builds().filter((build) => !isGoing(build))

  return (
    <Show when={builds().length > 0} fallback={<Empty title={props.nothing} />}>
      <Show when={moving().length > 0}>
        <Section title="In progress" count={moving().length}>
          <For each={moving()} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} />}
          </For>
        </Section>
      </Show>
      <Show when={finished().length > 0}>
        <Section title="Finished">
          <For each={finished()} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} />}
          </For>
          <Show when={builds().length < total()}>
            <Row title={`${builds().length} of ${total()}`}>
              <Button
                pending={loadingMore()}
                onClick={() => setPages((count) => count + 1)}
              >
                Show more
              </Button>
            </Row>
          </Show>
        </Section>
      </Show>
    </Show>
  )
}

export default function Builds() {
  const [search, setSearch] = useSearchParams()
  const insights = useQuery(() =>
    scoped(getBuildInsightsOptions({ client: client(), query: { days: 90 } })),
  )
  const show = (): Show => {
    const asked = Array.isArray(search.show) ? search.show[0] : search.show
    return isShow(asked) ? asked : 'all'
  }
  return (
    <Page title="Builds" meta={workload(answer(insights)?.queue, undefined)}>
      <Tabs
        label="Which builds"
        value={show()}
        onChange={(next) =>
          setSearch({ show: next === 'all' ? undefined : next })
        }
        tabs={[
          {
            id: 'all',
            title: 'All',
            body: () => (
              <BuildList filter={filters.all} nothing="No builds yet" />
            ),
          },
          {
            id: 'going',
            title: 'In progress',
            body: () => (
              <BuildList filter={filters.going} nothing="Nothing is building" />
            ),
          },
          {
            id: 'failed',
            title: 'Failed',
            body: () => (
              <BuildList filter={filters.failed} nothing="No failed builds" />
            ),
          },
          {
            id: 'mine',
            title: 'Mine',
            body: () => (
              <BuildList filter={filters.mine} nothing="No builds of yours" />
            ),
          },
        ]}
      />
    </Page>
  )
}
