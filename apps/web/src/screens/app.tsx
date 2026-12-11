// One app: what needs someone here, its pipelines and its builds.
import type {
  Build,
  Pipeline,
  ProjectDetailResponse,
} from '@oore/client/models'
import {
  getProjectOptions,
  listBuildsOptions,
  listPipelinesOptions,
} from '@oore/client/solid-query'
import { useNavigate } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, lazy, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { useAppActions } from '../data/app-actions'
import { buildsIn, can, manages, seesEveryApp } from '../data/permissions'
import { sendsEvents, triggers, trouble } from '../data/pipelines'
import { startable } from '../data/run-build'
import { session } from '../data/session'
import { useNeeds } from '../data/use-needs'
import {
  Empty,
  Field,
  Page,
  Row,
  Section,
  Sheet,
  Tabs,
  useOverlays,
  type Act,
  type MenuItem,
  type Tab,
} from '../kit'
import { AddPipeline } from './add-pipeline'
import { useAppFreeze } from './app-freeze'
import { BuildRow } from './build-row'
import { DetailRoute } from './detail-route'
import { NeedsSection } from './needs-section'
import { RunBuild } from './run-build'
import { useActionRunner, useSheetDraft, useTabParam } from './screen-helpers'

const AppReleases = lazy(() =>
  import('./app-releases').then((module) => ({ default: module.AppReleases })),
)
const AppSettings = lazy(() =>
  import('./app-settings').then((module) => ({ default: module.AppSettings })),
)
const BuildList = lazy(() =>
  import('./build-list').then((module) => ({ default: module.BuildList })),
)

const RECENT = 5

function useAppData(id: string) {
  const found = useQuery(() =>
    scoped(getProjectOptions({ client: client(), path: { project_id: id } })),
  )
  const asked = useQuery(() =>
    spared(
      scoped(
        listPipelinesOptions({ client: client(), path: { project_id: id } }),
      ),
    ),
  )
  const recent = useQuery(() =>
    spared(
      scoped(
        listBuildsOptions({
          client: client(),
          query: { project_id: id, limit: RECENT },
        }),
      ),
    ),
  )
  const data = createMemo(() => {
    const detail = found.data
    return detail
      ? {
          detail,
          pipelines: () => answer(asked)?.pipelines ?? [],
          recent: () => answer(recent)?.builds ?? [],
        }
      : undefined
  })
  return {
    get data() {
      return data()
    },
  }
}

type AppData = NonNullable<ReturnType<typeof useAppData>['data']>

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
  recent: Array<Build>
  /** Offered where the app has no pipeline yet. */
  add: Act | undefined
}) {
  const project = () => props.detail.project
  const everyNeed = useNeeds()
  const needs = () =>
    everyNeed().filter((need) => need.projectId === project().id)
  const allBuilds = () =>
    props.detail.build_count > RECENT
      ? { title: 'All builds', href: links.appBuilds(project().id) }
      : undefined
  return (
    <>
      <NeedsSection needs={needs()} local />
      <Show
        when={props.pipelines.length > 0}
        fallback={<Empty title="No pipelines yet" action={props.add} />}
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
      <Show when={props.recent.length > 0}>
        <Section title="Recent builds" all={allBuilds()}>
          <For each={props.recent} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} app={false} />}
          </For>
        </Section>
      </Show>
    </>
  )
}

const TABS = ['overview', 'builds', 'releases', 'settings'] as const

function AppPage(props: { data: AppData }) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const runner = useActionRunner()
  const detail = () => props.data.detail
  const project = () => detail().project
  const pipelines = () => props.data.pipelines()
  const [running, setRunning] = createSignal(false)
  const [tab, setTab] = useTabParam(TABS, 'overview', 'tab', [
    ['environments', 'releases'],
  ])
  const meta = () =>
    [project().repository_full_name, project().default_branch]
      .filter(Boolean)
      .join(' · ')
  const builds = () =>
    can(session().role, 'builds:write') || buildsIn(detail().current_user_role)
  const runs = () => builds() && startable(pipelines()).length > 0
  const action = (): Act | undefined =>
    runs() ? { verb: 'Run build', onAct: () => setRunning(true) } : undefined

  const actions = useAppActions(() => project().id)
  const owns = () =>
    seesEveryApp(session().role) || manages(detail().current_user_role)
  const sheet = useSheetDraft<{
    name: string
    branch: string
    adds: boolean
  }>(actions.update)
  const edit = () =>
    sheet.open({
      name: project().name,
      branch: project().default_branch ?? '',
      adds: project().auto_add_pipelines,
    })
  const save = async () => {
    const now = sheet.draft()
    if (!now) return
    try {
      await actions.update.mutate({
        name: now.name.trim(),
        default_branch: now.branch.trim() || null,
        auto_add_pipelines: now.adds,
      })
      sheet.close()
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = () => {
    const name = project().name
    return runner.confirmAndRun(
      {
        title: `Delete ${name}?`,
        consequence: 'Its pipelines, builds, files and releases go with it.',
        verb: 'Delete app',
      },
      async () => {
        await actions.remove.mutate()
        navigate(links.apps())
      },
      { done: `Deleted ${name}`, failed: 'Could not delete the app' },
    )
  }
  const [addingPipeline, setAddingPipeline] = createSignal(false)
  const freeze = useAppFreeze(() => project().id, owns)
  const follow = () => {
    const on = !project().is_favorite
    return runner.run(() => actions.follow.mutate(on), {
      done: on
        ? `Following ${project().name}`
        : `Not following ${project().name}`,
      failed: 'Could not change that',
    })
  }
  const menu = (): Array<MenuItem> => [
    {
      title: project().is_favorite ? 'Stop following' : 'Follow',
      onAct: () => void follow(),
    },
    ...(builds()
      ? [
          {
            title: 'Add pipeline',
            onAct: () => {
              setAddingPipeline(true)
            },
          },
        ]
      : []),
    ...freeze.menu(),
    ...(owns()
      ? [
          { title: 'Edit app', onAct: edit },
          { title: 'Delete app', onAct: () => void remove() },
        ]
      : []),
  ]
  const tabs = (): [Tab, Tab, ...Array<Tab>] => [
    {
      id: 'overview',
      title: 'Overview',
      body: () => (
        <Overview
          detail={detail()}
          pipelines={pipelines()}
          recent={props.data.recent()}
          add={
            builds()
              ? { verb: 'Add pipeline', onAct: () => setAddingPipeline(true) }
              : undefined
          }
        />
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
    {
      id: 'releases',
      title: 'Releases',
      body: () => <AppReleases projectId={project().id} />,
    },
    ...(owns()
      ? [
          {
            id: 'settings',
            title: 'Settings',
            body: () => <AppSettings project={project()} />,
          },
        ]
      : []),
  ]

  return (
    <Page
      title={project().name}
      crumbs={[{ title: 'Apps', href: links.apps() }]}
      meta={meta()}
      state={freeze.state()}
      action={action()}
      menu={menu()}
    >
      <Tabs label="App" value={tab()} onChange={setTab} tabs={tabs()} />
      <Show when={runs()}>
        <RunBuild
          open={running()}
          project={project()}
          pipelines={pipelines()}
          onClose={() => setRunning(false)}
        />
      </Show>
      <AddPipeline
        open={addingPipeline()}
        project={project()}
        onClose={() => setAddingPipeline(false)}
      />
      <freeze.Sheet />
      <Sheet
        open={sheet.isOpen()}
        title={`Edit ${project().name}`}
        verb="Save"
        pending={actions.update.isPending}
        error={sheet.error(actions.update)}
        onClose={sheet.close}
        onDone={() => void save()}
      >
        <Field
          kind="text"
          label="Name"
          value={sheet.draft()?.name ?? ''}
          onChange={sheet.field('name')}
        />
        <Field
          kind="code"
          label="Default branch"
          value={sheet.draft()?.branch ?? ''}
          onChange={sheet.field('branch')}
        />
        <Field
          kind="toggle"
          label="Add pipelines found in the repository"
          value={sheet.draft()?.adds ?? false}
          onChange={sheet.field('adds')}
        />
      </Sheet>
    </Page>
  )
}

export default function AppScreen() {
  return (
    <DetailRoute param="projectId" ask={useAppData}>
      {(data) => <AppPage data={data()} />}
    </DetailRoute>
  )
}
