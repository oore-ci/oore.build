// Every build, newest first: what is moving, then what finished.
import { getBuildInsightsOptions } from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { answer } from '../data/answer'
import { workload } from '../data/builds'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { Page, Tabs } from '../kit'
import { BuildList, type BuildFilter } from './build-list'
import { useBuildsFilter } from './builds-filter'

const filters = {
  all: {},
  going: { status: 'queued,scheduled,assigned,running' },
  failed: { status: 'failed,timed_out' },
  mine: { mine: true },
} satisfies Record<string, BuildFilter>

type Show = keyof typeof filters

function isShow(value: string | undefined): value is Show {
  return value !== undefined && value in filters
}

export default function Builds() {
  const [search, setSearch] = useSearchParams()
  const insights = useQuery(() =>
    spared(
      scoped(
        getBuildInsightsOptions({ client: client(), query: { days: 90 } }),
      ),
    ),
  )
  const narrowed = useBuildsFilter()
  const show = (): Show => {
    const asked = Array.isArray(search.show) ? search.show[0] : search.show
    return isShow(asked) ? asked : 'all'
  }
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
        onChange={(next) =>
          setSearch({ show: next === 'all' ? undefined : next })
        }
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
