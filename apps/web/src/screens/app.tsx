// One app: what needs someone here, its pipelines and its builds.
import type { Pipeline, ProjectDetailResponse } from '@oore/client/models'
import {
  getProjectOptions,
  listBuildsOptions,
  listPipelinesOptions,
} from '@oore/client/solid-query'
import { useNavigate, useParams, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, Show } from 'solid-js'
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
import { refusal } from '../data/refusal'
import {
  Button,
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
import { AppReleases } from './app-releases'
import { AppSettings } from './app-settings'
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
  /** Offered where the app has no pipeline yet. */
  add: Act | undefined
}) {
  const project = () => props.detail.project
  const everyNeed = useNeeds()
  const needs = () =>
    everyNeed().filter((need) => need.projectId === project().id)
  const recent = useQuery(() =>
    spared(
      scoped(
        listBuildsOptions({
          client: client(),
          query: { project_id: project().id, limit: RECENT },
        }),
      ),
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

const TABS = ['overview', 'builds', 'releases', 'settings'] as const
type TabId = (typeof TABS)[number]

function AppPage(props: { detail: ProjectDetailResponse }) {
  const [search, setSearch] = useSearchParams()
  const project = () => props.detail.project
  const asked = useQuery(() =>
    spared(
      scoped(
        listPipelinesOptions({
          client: client(),
          path: { project_id: project().id },
        }),
      ),
    ),
  )
  const pipelines = () => answer(asked)?.pipelines ?? []
  const [running, setRunning] = createSignal(false)

  const tab = (): TabId => {
    const wanted = Array.isArray(search.tab) ? search.tab[0] : search.tab
    if (wanted === 'environments') return 'releases'
    return TABS.find((id) => id === wanted) ?? 'overview'
  }
  const meta = () =>
    [project().repository_full_name, project().default_branch]
      .filter(Boolean)
      .join(' · ')
  const builds = () =>
    can(session().role, 'builds:write') ||
    buildsIn(props.detail.current_user_role)
  const runs = () => builds() && startable(pipelines()).length > 0
  const action = (): Act | undefined =>
    runs() ? { verb: 'Run build', onAct: () => setRunning(true) } : undefined

  const navigate = useNavigate()
  const overlays = useOverlays()
  const actions = useAppActions(() => project().id)
  const owns = () =>
    seesEveryApp(session().role) || manages(props.detail.current_user_role)
  const [editing, setEditing] = createSignal(false)
  const [name, setName] = createSignal('')
  const [branch, setBranch] = createSignal('')
  const [adds, setAdds] = createSignal(false)
  const edit = () => {
    setName(project().name)
    setBranch(project().default_branch ?? '')
    setAdds(project().auto_add_pipelines)
    setEditing(true)
  }
  const save = async () => {
    try {
      await actions.update.mutate({
        name: name().trim(),
        default_branch: branch().trim() || null,
        auto_add_pipelines: adds(),
      })
      setEditing(false)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = async () => {
    const yes = await overlays.confirm({
      title: `Delete ${project().name}?`,
      consequence: 'Its pipelines, builds, files and releases go with it.',
      verb: 'Delete app',
    })
    if (!yes) return
    try {
      await actions.remove.mutate()
      overlays.notify(`Deleted ${project().name}`)
      navigate(links.apps() ?? links.home())
    } catch {
      overlays.notify('Could not delete the app')
    }
  }
  const [addingPipeline, setAddingPipeline] = createSignal(false)
  const freeze = useAppFreeze(() => project().id, owns)
  const follow = async () => {
    const on = !project().is_favorite
    try {
      await actions.follow.mutate(on)
      overlays.notify(
        on ? `Following ${project().name}` : `Not following ${project().name}`,
      )
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not change that'))
    }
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
          detail={props.detail}
          pipelines={pipelines()}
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
      <Tabs
        label="App"
        value={tab()}
        onChange={(next) =>
          setSearch({ tab: next === 'overview' ? undefined : next })
        }
        tabs={tabs()}
      />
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
        open={editing()}
        title={`Edit ${project().name}`}
        verb="Save"
        pending={actions.update.isPending}
        error={
          actions.update.isError
            ? refusal(actions.update.error, 'Could not save')
            : undefined
        }
        onClose={() => setEditing(false)}
        onDone={() => void save()}
      >
        <Field kind="text" label="Name" value={name()} onChange={setName} />
        <Field
          kind="code"
          label="Default branch"
          value={branch()}
          onChange={setBranch}
        />
        <Field
          kind="toggle"
          label="Add pipelines found in the repository"
          value={adds()}
          onChange={setAdds}
        />
      </Sheet>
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
