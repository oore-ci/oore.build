// One pipeline: its file, what starts it, how it signs and publishes, and
// its builds.
import type {
  Build,
  Pipeline,
  PipelineDetailResponse,
  Project,
  PipelineWorkflowSummary,
} from '@oore/client/models'
import {
  getPipelineOptions,
  getProjectOptions,
  listBuildsOptions,
  listPipelineWorkflowsOptions,
} from '@oore/client/solid-query'
import { useNavigate, useParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, lazy, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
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
import { workflowLine } from '../data/pipeline-setup'
import { sendsEvents, trouble } from '../data/pipelines'
import { session } from '../data/session'
import {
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
import { BuildRow } from './build-row'
import { PipelineSetup } from './pipeline-setup'
import { RunBuild } from './run-build'
import { useActionRunner, useSheetDraft, useTabParam } from './screen-helpers'

const BuildList = lazy(() =>
  import('./build-list').then((module) => ({ default: module.BuildList })),
)
const Secrets = lazy(() =>
  import('./secrets').then((module) => ({ default: module.Secrets })),
)

const RECENT = 5

function Overview(props: {
  pipeline: Pipeline
  project: Project
  edits: boolean
  workflows: Array<PipelineWorkflowSummary>
  recentBuilds: Array<Build>
}) {
  // One workflow, or the one the pipeline is pinned to, is not a list.
  const workflows = () =>
    props.workflows.length > 1 && !props.pipeline.workflow
      ? props.workflows
      : []
  const allBuilds = () => ({
    title: 'All builds',
    href: `${links.pipeline(props.project.id, props.pipeline.id)}?tab=builds`,
  })

  return (
    <>
      <PipelineSetup
        pipeline={props.pipeline}
        project={props.project}
        edits={props.edits}
      />
      <Show when={workflows().length > 0}>
        <Section title="Workflows">
          <For each={workflows()} keyed={(workflow) => workflow.name}>
            {(workflow) => {
              const line = createMemo(() => workflowLine(workflow()))
              return (
                <Row
                  state={line().bad ? 'bad' : undefined}
                  title={workflow().name}
                  meta={line().text}
                >
                  {workflow().triggers.join(', ')}
                </Row>
              )
            }}
          </For>
        </Section>
      </Show>
      <Show when={props.recentBuilds.length > 0}>
        <Section title="Recent builds" all={allBuilds()}>
          <For each={props.recentBuilds} keyed={(build) => build.id}>
            {(build) => <BuildRow build={build()} app={false} />}
          </For>
        </Section>
      </Show>
    </>
  )
}

const TABS = ['overview', 'builds', 'secrets'] as const

function PipelinePage(props: {
  detail: PipelineDetailResponse
  project: Project
  projectRole: Parameters<typeof buildsIn>[0]
  workflows: Array<PipelineWorkflowSummary>
  recentBuilds: Array<Build>
}) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const runner = useActionRunner()
  const pipeline = () => props.detail.pipeline
  const actions = usePipelineActions(() => pipeline().id)

  const [running, setRunning] = createSignal(false)
  const sheet = useSheetDraft<PipelineEdit>(actions.update)
  const [tab, setTab] = useTabParam(TABS, 'overview')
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

  const turn = (on: boolean) =>
    runner.run(() => actions.update.mutate({ enabled: on }), {
      done: on ? 'Pipeline is on' : 'Pipeline is off',
      failed: 'Could not change the pipeline',
    })
  const save = async () => {
    const now = sheet.draft()
    if (!now) return
    try {
      await actions.update.mutate(changes(pipeline(), now))
      sheet.close()
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = () => {
    const name = pipeline().name
    return runner.confirmAndRun(
      {
        title: `Delete ${name}?`,
        consequence: 'Its builds stay. Its signing, secrets and settings go.',
        verb: 'Delete pipeline',
      },
      async () => {
        await actions.remove.mutate()
        navigate(links.app(props.project.id))
      },
      { done: `Deleted ${name}`, failed: 'Could not delete the pipeline' },
    )
  }
  const menu = (): Array<MenuItem> =>
    edits()
      ? [
          {
            title: 'Edit',
            onAct: () => sheet.open(editOf(pipeline())),
          },
          pipeline().enabled
            ? { title: 'Turn off', onAct: () => void turn(false) }
            : { title: 'Turn on', onAct: () => void turn(true) },
          { title: 'Delete pipeline', onAct: () => void remove() },
        ]
      : []

  const tabs = (): [Tab, Tab, ...Array<Tab>] => [
    {
      id: 'overview',
      title: 'Overview',
      body: () => (
        <Overview
          pipeline={pipeline()}
          project={props.project}
          edits={edits()}
          workflows={props.workflows}
          recentBuilds={props.recentBuilds}
        />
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
    ...(edits()
      ? [
          {
            id: 'secrets',
            title: 'Secrets',
            body: () => <Secrets scope={{ pipelineId: pipeline().id }} />,
          },
        ]
      : []),
  ]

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
      <Tabs label="Pipeline" value={tab()} onChange={setTab} tabs={tabs()} />
      <RunBuild
        open={running()}
        project={props.project}
        pipelines={[pipeline()]}
        pipelineId={pipeline().id}
        onClose={() => setRunning(false)}
      />
      <Sheet
        open={sheet.isOpen()}
        title={`Edit ${pipeline().name}`}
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
          label="File"
          value={sheet.draft()?.file ?? ''}
          onChange={sheet.field('file')}
        />
        <Field
          kind="code"
          label="Workflow"
          value={sheet.draft()?.workflow ?? ''}
          onChange={sheet.field('workflow')}
        />
        <Show when={sendsEvents(props.project)}>
          <Field
            kind="checks"
            label="Starts on"
            value={sheet.draft()?.events ?? []}
            options={START_EVENTS}
            onChange={sheet.field('events')}
          />
          <Field
            kind="code"
            label="Branches"
            value={sheet.draft()?.branches ?? ''}
            onChange={sheet.field('branches')}
          />
        </Show>
        <Field
          kind="number"
          label="Stop after"
          unit="minutes"
          value={sheet.draft()?.timeoutMinutes ?? 0}
          onChange={sheet.field('timeoutMinutes')}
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
  const listed = useQuery(() =>
    spared(
      scoped(
        listPipelineWorkflowsOptions({
          client: client(),
          path: { pipeline_id: props.pipelineId },
        }),
      ),
    ),
  )
  const recent = useQuery(() =>
    spared(
      scoped(
        listBuildsOptions({
          client: client(),
          query: { pipeline_id: props.pipelineId, limit: RECENT },
        }),
      ),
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
              workflows={answer(listed)?.workflows ?? []}
              recentBuilds={answer(recent)?.builds ?? []}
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
