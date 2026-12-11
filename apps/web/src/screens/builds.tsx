// Every build, newest first: what is moving, then what finished.
import { getBuildInsightsOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { answer } from '../data/answer'
import { workload } from '../data/builds'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { Page, Tabs } from '../kit'
import { BuildList, type BuildFilter } from './build-list'
import { useBuildsFilter } from './builds-filter'
import { useTabParam } from './screen-helpers'

const filters = {
  all: {},
  going: { status: 'queued,scheduled,assigned,running' },
  failed: { status: 'failed,timed_out' },
  mine: { mine: true },
} satisfies Record<string, BuildFilter>

const SHOWS = ['all', 'going', 'failed', 'mine'] as const

export default function Builds() {
  const insights = useQuery(() =>
    spared(
      scoped(
        getBuildInsightsOptions({ client: client(), query: { days: 90 } }),
      ),
    ),
  )
  const narrowed = useBuildsFilter()
  const [show, setShow] = useTabParam(SHOWS, 'all', 'show')
  return (
    <Page
      title="Builds"
      meta={narrowed.line() ?? workload(answer(insights)?.queue, undefined)}
      action={narrowed.act()}
      menu={narrowed.menu()}
    >
      <Tabs
        label="Which builds"
        value={show()}
        onChange={setShow}
        tabs={[
          {
            id: 'all',
            title: 'All',
            body: () => (
              <BuildList
                filter={{ ...filters.all, ...narrowed.query() }}
                nothing="No builds yet"
              />
            ),
          },
          {
            id: 'going',
            title: 'In progress',
            body: () => (
              <BuildList
                filter={{ ...filters.going, ...narrowed.query() }}
                nothing="Nothing is building"
              />
            ),
          },
          {
            id: 'failed',
            title: 'Failed',
            body: () => (
              <BuildList
                filter={{ ...filters.failed, ...narrowed.query() }}
                nothing="No failed builds"
              />
            ),
          },
          {
            id: 'mine',
            title: 'Mine',
            body: () => (
              <BuildList
                filter={{ ...filters.mine, ...narrowed.query() }}
                nothing="No builds of yours"
              />
            ),
          },
        ]}
      />
      <narrowed.Sheet />
    </Page>
  )
}
