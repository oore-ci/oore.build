// Every kit part on one screen, in the real shell. It is the first screen
// of the new app and stays as the reference for the next ones.
import { listBuildsOptions } from '@oore/client/solid-query'
import type { Build } from '@oore/client/models'
import { useQuery } from '@tanstack/solid-query'
import {
  createMemo,
  createSignal,
  createStore,
  Loading,
  Show,
  snapshot,
} from 'solid-js'
import { buildState } from '../data/builds'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import {
  Bad,
  Copy,
  Empty,
  Field,
  Log,
  Mono,
  Page,
  Row,
  Section,
  Sheet,
  Steps,
  Table,
  Tabs,
  took,
  useOverlays,
  type Column,
} from '../kit'
import { sampleLines, sampleSteps } from './kit-sample'

const SECOND = 1000

const buildColumns: [Column<Build>, ...Array<Column<Build>>] = [
  {
    title: 'Build',
    grow: 2,
    cell: (build) =>
      `#${build.build_number} ${build.commit_title ?? build.trigger_type}`,
  },
  { title: 'Branch', cell: (build) => <Mono>{build.branch}</Mono> },
  { title: 'By', cell: (build) => build.commit_author ?? build.trigger_actor },
  {
    title: 'Took',
    fit: true,
    keep: true,
    cell: (build) =>
      build.started_at && build.finished_at
        ? took((build.finished_at - build.started_at) * SECOND)
        : '',
  },
]

function Rows() {
  const overlays = useOverlays()
  const builds = useQuery(() =>
    scoped(listBuildsOptions({ client: client(), query: { limit: 5 } })),
  )
  return (
    <>
      <Section title="Row" count={6}>
        <Row
          state="bad"
          title="Failed"
          meta={<Bad>Build Android · exit 1</Bad>}
        >
          5m
        </Row>
        <Row state="need" title="Needs you" meta="iOS Release · #144">
          4m
        </Row>
        <Row state="run" title="Running" meta="Test · 1m 37s" />
        <Row state="wait" title="Queued" meta="Behind #143" />
        <Row state="ok" title="Succeeded" meta="3m 07s" />
        <Row state="skip" title="Skipped" meta="Publish to Play" />
      </Section>
      <Loading>
        <Show when={builds.data?.builds.length}>
          <Section
            title="Table"
            count={builds.data?.total}
            aside="Latest builds of this Oore"
          >
            <Table
              label="Latest builds"
              columns={buildColumns}
              items={builds.data?.builds ?? []}
              id={(build) => build.id}
              state={(build) => buildState(build.status)}
              menu={(build) => [
                {
                  title: 'Copy build id',
                  onAct: () => overlays.notify(`${build.id} copied`),
                },
              ]}
            />
          </Section>
        </Show>
      </Loading>
      <Section title="Values">
        <Row title="Mono" meta="Identifiers, paths, versions">
          <Mono>3f9c2ab</Mono>
        </Row>
        <Row title="Copy" meta="A value people paste elsewhere">
          <Copy label="Token" value="oore_rt_4f1e…c2ab" />
        </Row>
      </Section>
    </>
  )
}

const initial = {
  name: 'FlutterShop',
  branch: 'main',
  token: '',
  days: 30,
  provider: 'local',
  auto: true,
  keep: ['succeeded'],
}

type Draft = typeof initial

const draftKeys = [
  'name',
  'branch',
  'token',
  'days',
  'provider',
  'auto',
  'keep',
] as const satisfies ReadonlyArray<keyof Draft>

const providers = [
  { id: 'local', title: 'Local filesystem' },
  { id: 's3', title: 'Amazon S3' },
  { id: 'r2', title: 'Cloudflare R2' },
]

const outcomes = [
  { id: 'succeeded', title: 'Succeeded' },
  { id: 'failed', title: 'Failed' },
  { id: 'canceled', title: 'Canceled' },
]

function Fields(props: {
  draft: Draft
  set: <Key extends keyof Draft>(key: Key, value: Draft[Key]) => void
}) {
  return (
    <Section title="Field" count={7} aside="Seven of ten kinds">
      <Field
        kind="text"
        label="Name"
        value={props.draft.name}
        error={props.draft.name ? undefined : 'A name is required'}
        onChange={(value) => props.set('name', value)}
      />
      <Field
        kind="code"
        label="Branch"
        value={props.draft.branch}
        onChange={(value) => props.set('branch', value)}
      />
      <Field
        kind="secret"
        label="Upload token"
        stored
        value={props.draft.token}
        onChange={(value) => props.set('token', value)}
      />
      <Field
        kind="number"
        label="Delete builds older than"
        unit="days"
        value={props.draft.days}
        onChange={(value) => props.set('days', value)}
      />
      <Field
        kind="select"
        label="Provider"
        options={providers}
        value={props.draft.provider}
        onChange={(value) => props.set('provider', value)}
      />
      <Field
        kind="toggle"
        label="Clean up automatically"
        value={props.draft.auto}
        onChange={(value) => props.set('auto', value)}
      />
      <Field
        kind="checks"
        label="Never delete"
        options={outcomes}
        value={props.draft.keep}
        onChange={(value) => props.set('keep', value)}
      />
    </Section>
  )
}

function Timeline() {
  return (
    <Steps of="sample" steps={sampleSteps}>
      {(step) => (
        <Log
          of={step().id}
          title={step().title}
          state={step().state}
          took={took(step().duration)}
          cause={
            step().state === 'bad'
              ? 'Unresolved reference: shareSheet'
              : undefined
          }
          lines={sampleLines}
        />
      )}
    </Steps>
  )
}

export default function Kit() {
  const overlays = useOverlays()
  const [saved, setSaved] = createSignal<Draft>(initial)
  const [draft, setDraft] = createStore<Draft>(structuredClone(initial))
  const [sheet, setSheet] = createSignal(false)
  const set = <Key extends keyof Draft>(key: Key, value: Draft[Key]) =>
    setDraft((state) => {
      state[key] = value
    })
  const changes = createMemo(
    () =>
      draftKeys.filter(
        (key) => JSON.stringify(draft[key]) !== JSON.stringify(saved()[key]),
      ).length,
  )
  const ask = async () => {
    const yes = await overlays.confirm({
      title: 'Delete build #48?',
      consequence: 'Its log and files are removed for everyone.',
      verb: 'Delete',
    })
    overlays.notify(yes ? 'Confirmed' : 'Kept')
  }

  return (
    <Page
      title="Kit"
      crumbs={[{ title: 'Oore', href: '/' }, { title: 'Kit' }]}
      meta="15 parts · one stylesheet"
      state={{ is: 'run', text: 'Step 1 of 8', meta: 'App skeleton' }}
      facts={[
        { label: 'Runtime', value: 'Solid 2.0' },
        { label: 'Parts', value: 'UI SDK' },
        { label: 'Server data', value: 'Solid Query' },
        { label: 'Commit', value: <Mono>web-next</Mono> },
      ]}
      action={{ verb: 'Open sheet', onAct: () => setSheet(true) }}
      menu={[
        { title: 'Show a toast', onAct: () => overlays.notify('Saved') },
        { title: 'Ask to confirm', onAct: () => void ask() },
      ]}
      unsaved={{
        count: changes(),
        onDiscard: () => setDraft(() => structuredClone(saved())),
        onSave: () => {
          setSaved(structuredClone(snapshot(draft)))
          overlays.notify('Saved')
        },
      }}
    >
      <Tabs
        label="Kit parts"
        tabs={[
          { id: 'rows', title: 'Rows', body: () => <Rows /> },
          {
            id: 'fields',
            title: 'Fields',
            count: 7,
            body: () => <Fields draft={draft} set={set} />,
          },
          { id: 'build', title: 'Build', body: () => <Timeline /> },
          {
            id: 'empty',
            title: 'Empty',
            body: () => (
              <Empty
                title="No apps yet"
                action={{ verb: 'Add app', onAct: () => setSheet(true) }}
              />
            ),
          },
        ]}
      />
      <Sheet
        open={sheet()}
        title="Add app"
        verb="Add app"
        onClose={() => setSheet(false)}
        onDone={() => {
          setSheet(false)
          overlays.notify(`${draft.name} added`)
        }}
      >
        <Field
          kind="text"
          label="Name"
          value={draft.name}
          onChange={(value) => set('name', value)}
        />
        <Field
          kind="code"
          label="Branch"
          value={draft.branch}
          onChange={(value) => set('branch', value)}
        />
      </Sheet>
    </Page>
  )
}
