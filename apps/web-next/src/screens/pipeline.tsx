// One pipeline: its file, what starts it, how it signs and publishes, and
// its builds.
import type {
  Pipeline,
  PipelineDetailResponse,
  Project,
} from '@oore/client/models'
import {
  getPipelineAndroidSigningOptions,
  getPipelineAppStorePublishOptions,
  getPipelineGooglePlayPublishOptions,
  getPipelineIosSigningOptions,
  getPipelineOptions,
  getProjectOptions,
  listBuildsOptions,
  listPipelineSecretsOptions,
  listPipelineWorkflowsOptions,
} from '@oore/client/solid-query'
import { useNavigate, useParams, useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { buildsIn, can } from '../data/permissions'
import {
  changes,
  editOf,
  START_EVENTS,
  usePipelineActions,
  type PipelineEdit,
} from '../data/pipeline-actions'
import {
  androidSigningLine,
  appStoreLine,
  iosSigningLine,
  playLine,
  workflowLine,
  type SetupLine,
} from '../data/pipeline-setup'
import { sendsEvents, triggers, trouble } from '../data/pipelines'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import {
  Field,
  Mono,
  Page,
  Row,
  Section,
  Sheet,
  Tabs,
  useOverlays,
  type Act,
  type MenuItem,
} from '../kit'
import { BuildList } from './build-list'
import { BuildRow } from './build-row'
import { RunBuild } from './run-build'

const RECENT = 5

function SetupRow(props: { title: string; line: SetupLine | undefined }) {
  return (
    <Show when={props.line}>
      {(line) => (
        <Row
          state={line().bad ? 'bad' : undefined}
          title={props.title}
          meta={line().text}
        />
      )}
    </Show>
  )
}

function Overview(props: { pipeline: Pipeline; project: Project }) {
  const path = () => ({ pipeline_id: props.pipeline.id })
  const builds = (platform: 'android' | 'ios') =>
    props.pipeline.execution_config.platforms.includes(platform)
  /** A part of the setup, asked for only when the pipeline builds for it. */
  const part = <Options extends { enabled?: boolean }>(
    options: Options,
    wanted: boolean,
  ) => ({ ...options, enabled: options.enabled !== false && wanted })

  const ios = useQuery(() =>
    part(
      scoped(getPipelineIosSigningOptions({ client: client(), path: path() })),
      builds('ios'),
    ),
  )
  const android = useQuery(() =>
    part(
      scoped(
        getPipelineAndroidSigningOptions({ client: client(), path: path() }),
      ),
      builds('android'),
    ),
  )
  const appStore = useQuery(() =>
    part(
      scoped(
        getPipelineAppStorePublishOptions({ client: client(), path: path() }),
      ),
      builds('ios'),
    ),
  )
  const play = useQuery(() =>
    part(
      scoped(
        getPipelineGooglePlayPublishOptions({ client: client(), path: path() }),
      ),
      builds('android'),
    ),
  )
  const secrets = useQuery(() =>
    scoped(listPipelineSecretsOptions({ client: client(), path: path() })),
  )
  const listed = useQuery(() =>
    scoped(listPipelineWorkflowsOptions({ client: client(), path: path() })),
  )
  const recent = useQuery(() =>
    scoped(
      listBuildsOptions({
        client: client(),
        query: { pipeline_id: props.pipeline.id, limit: RECENT },
      }),
    ),
  )

  const line = <Asked,>(
    source: { isError: boolean; data: Asked | undefined },
    platform: 'android' | 'ios',
    say: (asked: Asked) => SetupLine | undefined,
  ) => {
    const asked = answer(source, builds(platform))
    return asked ? say(asked) : undefined
  }
  const secretNames = () =>
    (answer(secrets)?.secrets ?? []).map((secret) => secret.name)
  // One workflow, or the one the pipeline is pinned to, is not a list.
  const workflows = () => {
    const all = answer(listed)?.workflows ?? []
    return all.length > 1 && !props.pipeline.workflow ? all : []
  }
  const recentBuilds = () => answer(recent)?.builds ?? []
  const file = () =>
    [props.pipeline.config_path, props.pipeline.workflow]
      .filter(Boolean)
      .join(' · ')
  const allBuilds = () => ({
    title: 'All builds',
    href: `${links.pipeline(props.project.id, props.pipeline.id)}?tab=builds`,
  })

  return (
    <>
      <Section title="Setup">
        <Row title="File" meta={<Mono>{file()}</Mono>} />
        <Row
          title="Starts on"
          meta={triggers(props.pipeline, sendsEvents(props.project))}
        />
        <SetupRow
          title="iOS signing"
          line={line(ios, 'ios', (asked) =>
            iosSigningLine(asked, nowSeconds()),
          )}
        />
        <SetupRow
          title="Android signing"
          line={line(android, 'android', androidSigningLine)}
        />
        <SetupRow
          title="App Store"
          line={line(appStore, 'ios', appStoreLine)}
        />
        <SetupRow title="Google Play" line={line(play, 'android', playLine)} />
        <Show when={secretNames().length > 0}>
          <Row title="Secrets" meta={<Mono>{secretNames().join(', ')}</Mono>} />
        </Show>
      </Section>
      <Show when={workflows().length > 0}>
        <Section title="Workflows">
          <For each={workflows()} keyed={(workflow) => workflow.name}>
            {(workflow) => (
              <Row
                state={workflowLine(workflow()).bad ? 'bad' : undefined}
                title={workflow().name}
                meta={workflowLine(workflow()).text}
              >
                {workflow().triggers.join(', ')}
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Show when={recentBuilds().length > 0}>
        <Section title="Recent builds" all={allBuilds()}>
          <For each={recentBuilds()} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} app={false} />}
          </For>
        </Section>
      </Show>
    </>
  )
}

const TABS = ['overview', 'builds'] as const
type TabId = (typeof TABS)[number]

function PipelinePage(props: {
  detail: PipelineDetailResponse
  project: Project
  projectRole: Parameters<typeof buildsIn>[0]
}) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const [search, setSearch] = useSearchParams()
  const pipeline = () => props.detail.pipeline
  const actions = usePipelineActions(() => pipeline().id)

  const [running, setRunning] = createSignal(false)
  const [edit, setEdit] = createSignal<PipelineEdit>()
  const typed = <Key extends keyof PipelineEdit>(key: Key) => {
    return (value: PipelineEdit[Key]) =>
      setEdit((now) => (now ? { ...now, [key]: value } : now))
  }

  const tab = (): TabId => {
    const wanted = Array.isArray(search.tab) ? search.tab[0] : search.tab
    return TABS.find((id) => id === wanted) ?? 'overview'
  }
  const edits = () =>
    can(session().role, 'builds:write') || buildsIn(props.projectRole)
  const wrong = () => trouble(pipeline())
  const state = () => {
    const what = wrong()
    if (what) return { is: 'bad' as const, text: what }
    return pipeline().enabled ? undefined : { is: 'none' as const, text: 'Off' }
  }
  const action = (): Act | undefined =>
    edits() && pipeline().enabled
      ? { verb: 'Run build', onAct: () => setRunning(true) }
      : undefined

  const turn = async (on: boolean) => {
    try {
      await actions.update.mutate({ enabled: on })
      overlays.notify(on ? 'Pipeline is on' : 'Pipeline is off')
    } catch {
      overlays.notify('Could not change the pipeline')
    }
  }
  const save = async () => {
    const now = edit()
    if (!now) return
    try {
      await actions.update.mutate(changes(pipeline(), now))
      setEdit(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = async () => {
    const yes = await overlays.confirm({
      title: `Delete ${pipeline().name}?`,
      consequence: 'Its builds stay. Its signing, secrets and settings go.',
      verb: 'Delete pipeline',
    })
    if (!yes) return
    try {
      await actions.remove.mutate()
      overlays.notify(`Deleted ${pipeline().name}`)
      navigate(links.app(props.project.id) ?? links.home())
    } catch {
      overlays.notify('Could not delete the pipeline')
    }
  }
  const menu = (): Array<MenuItem> =>
    edits()
      ? [
          {
            title: 'Edit',
            onAct: () => {
              setEdit(editOf(pipeline()))
            },
          },
          pipeline().enabled
            ? { title: 'Turn off', onAct: () => void turn(false) }
            : { title: 'Turn on', onAct: () => void turn(true) },
          { title: 'Delete pipeline', onAct: () => void remove() },
        ]
      : []

  return (
    <Page
      title={pipeline().name}
      crumbs={[
        { title: 'Apps', href: links.apps() },
        { title: props.project.name, href: links.app(props.project.id) },
      ]}
      state={state()}
      action={action()}
      menu={menu()}
    >
      <Tabs
        label="Pipeline"
        value={tab()}
        onChange={(next) =>
          setSearch({ tab: next === 'overview' ? undefined : next })
        }
        tabs={[
          {
            id: 'overview',
            title: 'Overview',
            body: () => (
              <Overview pipeline={pipeline()} project={props.project} />
            ),
          },
          {
            id: 'builds',
            title: 'Builds',
            count: props.detail.build_count,
            body: () => (
              <BuildList
                filter={{ pipeline_id: pipeline().id }}
                nothing="No builds yet"
                app={false}
              />
            ),
          },
        ]}
      />
      <RunBuild
        open={running()}
        project={props.project}
        pipelines={[pipeline()]}
        pipelineId={pipeline().id}
        onClose={() => setRunning(false)}
      />
      <Sheet
        open={edit() !== undefined}
        title={`Edit ${pipeline().name}`}
        verb="Save"
        pending={actions.update.isPending}
        error={actions.update.isError ? 'Could not save' : undefined}
        onClose={() => setEdit(undefined)}
        onDone={() => void save()}
      >
        <Field
          kind="text"
          label="Name"
          value={edit()?.name ?? ''}
          onChange={typed('name')}
        />
        <Field
          kind="code"
          label="File"
          value={edit()?.file ?? ''}
          onChange={typed('file')}
        />
        <Field
          kind="code"
          label="Workflow"
          value={edit()?.workflow ?? ''}
          onChange={typed('workflow')}
        />
        <Show when={sendsEvents(props.project)}>
          <Field
            kind="checks"
            label="Starts on"
            value={edit()?.events ?? []}
            options={START_EVENTS}
            onChange={typed('events')}
          />
          <Field
            kind="code"
            label="Branches"
            value={edit()?.branches ?? ''}
            onChange={typed('branches')}
          />
        </Show>
        <Field
          kind="number"
          label="Stop after"
          unit="minutes"
          value={edit()?.timeoutMinutes ?? 0}
          onChange={typed('timeoutMinutes')}
        />
      </Sheet>
    </Page>
  )
}

function Loaded(props: { projectId: string; pipelineId: string }) {
  const found = useQuery(() =>
    scoped(
      getPipelineOptions({
        client: client(),
        path: { pipeline_id: props.pipelineId },
      }),
    ),
  )
  const app = useQuery(() =>
    scoped(
      getProjectOptions({
        client: client(),
        path: { project_id: props.projectId },
      }),
    ),
  )
  return (
    <Show when={found.data}>
      {(detail) => (
        <Show when={app.data}>
          {(project) => (
            <PipelinePage
              detail={detail()}
              project={project().project}
              projectRole={project().current_user_role}
            />
          )}
        </Show>
      )}
    </Show>
  )
}

export default function PipelineScreen() {
  const params = useParams()
  return (
    <Show when={params.pipelineId} keyed>
      {(pipelineId) => (
        <Loaded projectId={params.projectId ?? ''} pipelineId={pipelineId} />
      )}
    </Show>
  )
}
