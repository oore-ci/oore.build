// One app: what needs someone here, its pipelines and its builds.
import type { Pipeline, ProjectDetailResponse } from '@oore/client/models'
import {
  getProjectOptions,
  listBuildsOptions,
  listPipelinesOptions,
} from '@oore/client/solid-query'
import { useParams, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { buildsIn, can } from '../data/permissions'
import { sendsEvents, triggers, trouble } from '../data/pipelines'
import { startable } from '../data/run-build'
import { session } from '../data/session'
import { useNeeds } from '../data/use-needs'
import { Button, Empty, Page, Row, Section, Tabs, type Act } from '../kit'
import { BuildList } from './build-list'
import { BuildRow } from './build-row'
import { RunBuild } from './run-build'

const RECENT = 5

function PipelineRow(props: { pipeline: Pipeline; sendsEvents: boolean }) {
  const wrong = () => trouble(props.pipeline)
  const meta = () => {
    if (!props.pipeline.enabled) return 'Off'
    return wrong() ?? triggers(props.pipeline, props.sendsEvents)
  }
  return (
    <Row
      state={wrong() ? 'bad' : undefined}
      title={props.pipeline.name}
      meta={meta()}
      href={links.pipeline(props.pipeline.project_id, props.pipeline.id)}
    />
  )
}

function Overview(props: {
  detail: ProjectDetailResponse
  pipelines: Array<Pipeline>
}) {
  const project = () => props.detail.project
  const everyNeed = useNeeds()
  const needs = () =>
    everyNeed().filter((need) => need.projectId === project().id)
  const recent = useQuery(() =>
    scoped(
      listBuildsOptions({
        client: client(),
        query: { project_id: project().id, limit: RECENT },
      }),
    ),
  )
  const builds = () => answer(recent)?.builds ?? []
  const allBuilds = () => {
    const href = links.appBuilds(project().id)
    return href && props.detail.build_count > RECENT
      ? { title: 'All builds', href }
      : undefined
  }
  return (
    <>
      <Show when={needs().length > 0}>
        <Section title="Needs you" count={needs().length}>
          <For each={needs()} keyed={(need) => need.key}>
            {(need) => (
              <Row
                state={need().is}
                title={need().here ?? need().title}
                meta={need().meta}
              >
                <Show when={need().href}>
                  {(href) => <Button href={href()}>{need().verb}</Button>}
                </Show>
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Show
        when={props.pipelines.length > 0}
        fallback={<Empty title="No pipelines yet" />}
      >
        <Section title="Pipelines">
          <For each={props.pipelines} keyed={(pipeline) => pipeline.id}>
            {(pipeline) => (
              <PipelineRow
                pipeline={pipeline()}
                sendsEvents={sendsEvents(project())}
              />
            )}
          </For>
        </Section>
      </Show>
      <Show when={builds().length > 0}>
        <Section title="Recent builds" all={allBuilds()}>
          <For each={builds()} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} app={false} />}
          </For>
        </Section>
      </Show>
    </>
  )
}

const TABS = ['overview', 'builds'] as const
type TabId = (typeof TABS)[number]

function AppPage(props: { detail: ProjectDetailResponse }) {
  const [search, setSearch] = useSearchParams()
  const project = () => props.detail.project
  const asked = useQuery(() =>
    scoped(
      listPipelinesOptions({
        client: client(),
        path: { project_id: project().id },
      }),
    ),
  )
  const pipelines = () => answer(asked)?.pipelines ?? []
  const [running, setRunning] = createSignal(false)

  const tab = (): TabId => {
    const wanted = Array.isArray(search.tab) ? search.tab[0] : search.tab
    return TABS.find((id) => id === wanted) ?? 'overview'
  }
  const meta = () =>
    [project().repository_full_name, project().default_branch]
      .filter(Boolean)
      .join(' · ')
  const runs = () =>
    (can(session().role, 'builds:write') ||
      buildsIn(props.detail.current_user_role)) &&
    startable(pipelines()).length > 0
  const action = (): Act | undefined =>
    runs() ? { verb: 'Run build', onAct: () => setRunning(true) } : undefined

  return (
    <Page
      title={project().name}
      crumbs={[{ title: 'Apps', href: links.apps() }]}
      meta={meta()}
      action={action()}
    >
      <Tabs
        label="App"
        value={tab()}
        onChange={(next) =>
          setSearch({ tab: next === 'overview' ? undefined : next })
        }
        tabs={[
          {
            id: 'overview',
            title: 'Overview',
            body: () => (
              <Overview detail={props.detail} pipelines={pipelines()} />
            ),
          },
          {
            id: 'builds',
            title: 'Builds',
            body: () => (
              <BuildList
                filter={{ project_id: project().id }}
                nothing="No builds yet"
                app={false}
              />
            ),
          },
        ]}
      />
      <Show when={runs()}>
        <RunBuild
          open={running()}
          project={project()}
          pipelines={pipelines()}
          onClose={() => setRunning(false)}
        />
      </Show>
    </Page>
  )
}

function Loaded(props: { id: string }) {
  const found = useQuery(() =>
    scoped(
      getProjectOptions({ client: client(), path: { project_id: props.id } }),
    ),
  )
  return (
    <Show when={found.data}>{(detail) => <AppPage detail={detail()} />}</Show>
  )
}

export default function AppScreen() {
  const params = useParams()
  return (
    <Show when={params.projectId} keyed>
      {(id) => <Loaded id={id} />}
    </Show>
  )
}
