// The slower look: how builds went over a period, what got flaky or slow,
// and what the stores measure.
import type {
  BuildInsightsResponse,
  BuildTrendsResponse,
  ProjectBuildInsights,
  StoreAppVitals,
  StoreVitalsResponse,
} from '@oore/client/models'
import {
  getBuildInsightsOptions,
  getBuildTrendsOptions,
  getStoreVitalsOptions,
} from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, For, latest, Show } from 'solid-js'
import { buildState } from '../data/builds'
import { scoped, when } from '../data/cache'
import { client } from '../data/client'
import {
  busiest,
  failingLine,
  healthFacts,
  passed,
  PERIODS,
  periodTitle,
  slowerLine,
  storeName,
  typical,
  vitalsLine,
  vitalsTrouble,
  type Period,
} from '../data/insights'
import { links } from '../data/links'
import { since } from '../data/time'
import {
  Bad,
  Empty,
  Page,
  Row,
  Section,
  Table,
  Tabs,
  type Column,
  type MenuItem,
} from '../kit'

const apps: [
  Column<ProjectBuildInsights>,
  ...Array<Column<ProjectBuildInsights>>,
] = [
  { title: 'App', grow: 2, cell: (app) => app.project_name },
  { title: 'Builds', cell: (app) => app.totals.finished },
  { title: 'Passed', keep: true, cell: (app) => passed(app.totals) ?? '' },
  { title: 'Typical build', cell: typical },
  {
    title: 'Built',
    fit: true,
    keep: true,
    cell: (app) => since(app.last_finished_at),
  },
]

function Builds(props: { insights: BuildInsightsResponse }) {
  const failing = () => props.insights.failing_pipelines
  return (
    <Show
      when={props.insights.projects.length > 0}
      fallback={<Empty title="No builds in this period" />}
    >
      <Show when={failing().length > 0}>
        <Section title="Failing pipelines" count={failing().length}>
          <For each={failing()} keyed={(pipeline) => pipeline.pipeline_id}>
            {(pipeline) => (
              <Row
                state="bad"
                title={`${pipeline().project_name} · ${pipeline().pipeline_name}`}
                meta={failingLine(pipeline())}
                href={links.build(pipeline().last_failed_build_id)}
              >
                {since(pipeline().last_failed_at)}
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Section title="Apps">
        <Table
          label="Apps"
          columns={apps}
          items={busiest(props.insights.projects)}
          id={(app) => app.project_id}
          state={(app) => buildState(app.last_status)}
          href={(app) => links.app(app.project_id)}
        />
      </Section>
    </Show>
  )
}

function Trends(props: { trends: BuildTrendsResponse }) {
  const flaky = () => props.trends.flaky_tests
  const slower = () => props.trends.slower_steps
  return (
    <Show
      when={flaky().length + slower().length > 0}
      fallback={<Empty title="Nothing got flaky or slower" />}
    >
      <Show when={flaky().length > 0}>
        <Section title="Flaky tests" count={flaky().length}>
          <For
            each={flaky()}
            keyed={(found) =>
              `${found.pipeline_id} ${found.suite} ${found.name}`
            }
          >
            {(found) => (
              <Row
                title={found().name}
                meta={`${found().project_name} · ${found().pipeline_name}`}
                href={links.build(found().failed_build_id)}
              >
                {found().occurrences === 1
                  ? 'Flipped once'
                  : `Flipped ${found().occurrences} times`}
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Show when={slower().length > 0}>
        <Section title="Slower steps" count={slower().length}>
          <For
            each={slower()}
            keyed={(step) => `${step.pipeline_id} ${step.step}`}
          >
            {(step) => (
              <Row
                title={step().step}
                meta={`${step().project_name} · ${step().pipeline_name}`}
                href={links.pipeline(step().project_id, step().pipeline_id)}
              >
                {slowerLine(step())}
              </Row>
            )}
          </For>
        </Section>
      </Show>
    </Show>
  )
}

function Stores(props: { vitals: StoreVitalsResponse }) {
  const issues = createMemo(() =>
    props.vitals.apps
      .flatMap((app) => app.issues.map((issue) => ({ app, issue })))
      .toSorted((one, other) => other.issue.users - one.issue.users),
  )
  return (
    <Show
      when={props.vitals.apps.length > 0}
      fallback={<Empty title="No store is connected" />}
    >
      <Section title="Stores">
        <For
          each={props.vitals.apps}
          keyed={(app) => `${app.project_id} ${app.store}`}
        >
          {(app) => {
            const summary = createMemo(() => {
              const current: StoreAppVitals = app()
              const line = vitalsLine(current)
              const trouble = vitalsTrouble(current)
              const state: 'bad' | 'ok' | 'none' = trouble
                ? 'bad'
                : line
                  ? 'ok'
                  : 'none'
              return {
                state,
                meta: [
                  storeName(current),
                  line ?? (current.error ? undefined : 'Nothing measured yet'),
                ]
                  .filter(Boolean)
                  .join(' · '),
                trouble,
              }
            })
            return (
              <Row
                state={summary().state}
                title={app().project_name}
                meta={summary().meta}
                href={links.appReleases(app().project_id)}
              >
                <Show when={summary().trouble}>
                  {(trouble) => <Bad>{trouble()}</Bad>}
                </Show>
              </Row>
            )
          }}
        </For>
      </Section>
      <Show when={issues().length > 0}>
        <Section title="Top issues">
          <For
            each={issues()}
            keyed={(found) =>
              `${found.app.project_id} ${found.issue.cause} ${found.issue.location}`
            }
          >
            {(found) => (
              <Row
                title={found().issue.cause}
                meta={`${found().app.project_name} · ${found().issue.location}`}
                href={found().issue.url ?? undefined}
              >
                {found().issue.users} users
              </Row>
            )}
          </For>
        </Section>
      </Show>
    </Show>
  )
}

const TABS = ['builds', 'trends', 'stores'] as const
type TabId = (typeof TABS)[number]

export default function Insights() {
  const [search, setSearch] = useSearchParams()
  const one = (value: string | Array<string> | undefined) =>
    Array.isArray(value) ? value[0] : value
  const days = (): Period =>
    PERIODS.find((period) => String(period) === one(search.days)) ?? 7
  const tab = (): TabId => TABS.find((id) => id === one(search.tab)) ?? 'builds'

  const insights = useQuery(() =>
    scoped(
      getBuildInsightsOptions({ client: client(), query: { days: days() } }),
    ),
  )
  const trends = useQuery(() =>
    when(
      scoped(
        getBuildTrendsOptions({ client: client(), query: { days: days() } }),
      ),
      tab() === 'trends',
    ),
  )
  const vitals = useQuery(() =>
    when(
      scoped(getStoreVitalsOptions({ client: client() })),
      tab() === 'stores',
    ),
  )
  const menu = (): Array<MenuItem> =>
    PERIODS.filter((period) => period !== days()).map((period) => ({
      title: periodTitle(period),
      onAct: () => {
        setSearch({ days: period === 7 ? undefined : String(period) })
      },
    }))

  return (
    <Page
      title="Insights"
      // The period picked shows at once; its numbers follow when they land.
      meta={periodTitle(latest(days))}
      facts={insights.isSuccess ? healthFacts(insights.data) : []}
      menu={menu()}
    >
      <Tabs
        label="Insights"
        value={tab()}
        onChange={(next) =>
          setSearch({ tab: next === 'builds' ? undefined : next })
        }
        tabs={[
          {
            id: 'builds',
            title: 'Builds',
            body: () => (
              <Show when={insights.data}>
                {(found) => <Builds insights={found()} />}
              </Show>
            ),
          },
          {
            id: 'trends',
            title: 'Trends',
            body: () => (
              <Show when={trends.data}>
                {(found) => <Trends trends={found()} />}
              </Show>
            ),
          },
          {
            id: 'stores',
            title: 'Stores',
            body: () => (
              <Show when={vitals.data}>
                {(found) => <Stores vitals={found()} />}
              </Show>
            ),
          },
        ]}
      />
    </Page>
  )
}
