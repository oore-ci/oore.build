// A list of builds: what is moving, then what finished, a page at a time.
import type { Build } from '@oore/client/models'
import { listBuildsOptions } from '@oore/client/solid-query'
import { useQueries } from '@tanstack/solid-query'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { isGoing, movingFirst } from '../data/builds'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { Button, Empty, Row, Section } from '../kit'
import { BuildRow } from './build-row'

const PAGE = 50

export interface BuildFilter {
  status?: string
  mine?: boolean
  project_id?: string
  pipeline_id?: string
  branch?: string
  actor?: string
}

export function BuildList(props: {
  filter: BuildFilter
  /** The one line shown when the filter matches nothing. */
  nothing: string
  /** False where every build is the same app's. */
  app?: boolean
}) {
  // Another filter is another list: it starts at its first page again.
  const [pages, setPages] = createSignal(
    () => (JSON.stringify(props.filter), 1),
  )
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
            {(build) => <BuildRow build={build()} app={props.app} />}
          </For>
        </Section>
      </Show>
      <Show when={finished().length > 0}>
        <Section title="Finished">
          <For each={finished()} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} app={props.app} />}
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
