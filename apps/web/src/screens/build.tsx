// One build: where it stands, its steps on one time axis with the log of
// the step that matters, and the files it produced.
import type { Artifact, Build, BuildDetailResponse } from '@oore/client/models'
import {
  getBuildFailureHintOptions,
  getBuildOptions,
  listArtifactsOptions,
  listReleasesOptions,
} from '@oore/client/solid-query'
import { useNavigate, useParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, lazy, Loading, Show } from 'solid-js'
import {
  downloadAddress,
  installAddress,
  useBuildActions,
} from '../data/build-actions'
import { useBuildLog } from '../data/build-log'
import { inWords, isGoing, verdict } from '../data/builds'
import { installDevice, installFor } from '../data/installs'
import { scoped, spared, when } from '../data/cache'
import { client } from '../data/client'
import { copyText, fileSize, saveText } from '../data/files'
import { links } from '../data/links'
import { pollNow } from '../data/live'
import { can, isTester } from '../data/permissions'
import { refresh } from '../data/refresh'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { testsLine, type TestsLine } from '../data/tests'
import { useBuildTests, useExplanation } from '../data/use-explanation'
import {
  failureLine,
  logLines,
  logText,
  looseLog,
  readLog,
  retryLabel,
  stepState,
  timeline,
  type StepLog,
} from '../data/steps'
import { nowSeconds, thisSecond } from '../data/time'
import { answer } from '../data/answer'
import {
  Bad,
  Button,
  Empty,
  Field,
  Log,
  Mono,
  Page,
  Pending,
  Row,
  Section,
  Sheet,
  Steps,
  took,
  useOverlays,
  type Act,
  type Crumb,
  type Fact,
  type MenuItem,
} from '../kit'
import { FailedTests, Why } from './build-why'
import { ReleaseRow } from './release-row'

const TesterBuild = lazy(() =>
  import('./tester-build').then((module) => ({ default: module.TesterBuild })),
)

const GOING_POLL_MS = 5000
const SHA = 7

function crumbs(build: Build): Array<Crumb> {
  return [
    {
      title: build.context?.project_name ?? 'App',
      href: links.app(build.project_id),
    },
    ...(build.context?.pipeline_name
      ? [
          {
            title: [build.context.pipeline_name, build.workflow]
              .filter(Boolean)
              .join(' · '),
          },
        ]
      : []),
    { title: `#${build.build_number}` },
  ]
}

function version(build: Build): string | undefined {
  if (!build.version_name) return undefined
  return build.version_code
    ? `${build.version_name} (${build.version_code})`
    : build.version_name
}

function facts(build: Build, tests: TestsLine | undefined): Array<Fact> {
  const ref = build.branch ?? build.trigger_ref
  const commit = [build.commit_sha?.slice(0, SHA), ref].filter(Boolean)
  const by = [
    build.commit_author ?? build.trigger_actor,
    inWords(build.trigger_event ?? build.trigger_type),
  ].filter(Boolean)
  return [
    { label: 'Version', value: version(build) },
    {
      label: 'Commit',
      value: commit.length > 0 ? <Mono>{commit.join(' · ')}</Mono> : undefined,
    },
    { label: 'Started by', value: by.join(' · ') },
    { label: 'Runner', value: build.context?.runner_name },
    {
      label: 'Tests',
      value: tests?.failed ? <Bad>{tests.text}</Bad> : tests?.text,
    },
  ].flatMap((fact) =>
    fact.value ? [{ label: fact.label, value: fact.value }] : [],
  )
}

function Files(props: { files: Array<Artifact> }) {
  const overlays = useOverlays()
  const device = installDevice(navigator.userAgent)
  const download = async (file: Artifact) => {
    try {
      location.assign(await downloadAddress(file.id))
    } catch {
      overlays.notify(`Could not download ${file.name}`)
    }
  }
  // On a phone, the file made for it installs instead of downloading.
  const mine = () => installFor(props.files, device, nowSeconds())
  const install = async (file: Artifact) => {
    try {
      location.assign(await installAddress(file.id))
    } catch {
      overlays.notify(`Could not install ${file.name}`)
    }
  }
  return (
    <Show when={props.files.length > 0}>
      <Section title="Files">
        <For each={props.files} keyed={(file) => file.id}>
          {(file) => (
            <Row
              title={file().name}
              meta={file().file_size ? fileSize(file().file_size ?? 0) : ''}
            >
              <Show
                when={mine()?.id === file().id}
                fallback={
                  <Button onClick={() => void download(file())}>
                    Download
                  </Button>
                }
              >
                <Button primary onClick={() => void install(file())}>
                  Install
                </Button>
              </Show>
            </Row>
          )}
        </For>
      </Section>
    </Show>
  )
}

function Released(props: { buildId: string }) {
  const listed = useQuery(() =>
    spared(
      scoped(
        listReleasesOptions({
          client: client(),
          query: { build_id: props.buildId },
        }),
      ),
    ),
  )
  const releases = () => answer(listed)?.releases ?? []
  return (
    <Show when={releases().length > 0}>
      <Section title="Released">
        <For each={releases()} keyed={(release) => release.id}>
          {(release) => <ReleaseRow release={release()} by="store" />}
        </For>
      </Section>
    </Show>
  )
}

function BuildPage(props: { detail: BuildDetailResponse }) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const build = () => props.detail.build
  const buildId = () => build().id
  const path = () => ({ build_id: buildId() })
  const going = createMemo(() => isGoing(build()))
  const stopped = () =>
    build().status === 'failed' || build().status === 'timed_out'

  const files = useQuery(() =>
    spared(scoped(listArtifactsOptions({ client: client(), path: path() }))),
  )
  const hint = useQuery(() =>
    when(
      spared(
        scoped(getBuildFailureHintOptions({ client: client(), path: path() })),
      ),
      stopped(),
    ),
  )
  const tests = useBuildTests(buildId, () => !going())
  const why = useExplanation(buildId, stopped, () => build().finished_at)
  const log = useBuildLog(buildId, going, () => refresh('Builds'))
  const hasLog = createMemo(() => log.lines().length > 0)
  const actions = useBuildActions(buildId)

  const read = createMemo(() =>
    readLog(log.lines(), build().step_results ?? []),
  )
  const steps = () => read().steps
  // A log that names no steps is shown whole.
  const whole = () =>
    steps().every((step) => step.lines.length === 0) && read().loose.length > 0
      ? looseLog(read().loose, build().status)
      : undefined
  const writes = () => can(session().role, 'builds:write')
  const waitsForApproval = () => build().approval?.state === 'pending'

  const [rejecting, setRejecting] = createSignal(false)
  const [reason, setReason] = createSignal('')

  const open = (next: Build, said: string) => {
    overlays.notify(said)
    navigate(links.build(next.id))
  }
  /** Runs one action and says how it went, in a line. */
  const attempt = async <Made,>(
    act: Promise<Made>,
    done: (made: Made) => void,
    failed: string,
  ) => {
    try {
      done(await act)
    } catch {
      overlays.notify(failed)
    }
  }
  const cancel = async () => {
    const yes = await overlays.confirm({
      title: `Cancel build #${build().build_number}?`,
      consequence: 'The runner stops and the build ends as canceled.',
      verb: 'Cancel build',
      keep: 'Keep running',
    })
    if (!yes) return
    await attempt(
      actions.cancel.mutate(),
      () => overlays.notify('Cancel requested'),
      'Could not cancel the build',
    )
  }
  const runAgain = () =>
    void attempt(
      actions.runAgain.mutate(),
      (made) => open(made.build, `Queued as #${made.build.build_number}`),
      'Could not run the build again',
    )
  const retry = (step: string) =>
    void attempt(
      actions.retryStep.mutate(step),
      (made) => open(made.build, `Queued as #${made.build.build_number}`),
      `Could not retry the ${retryLabel(step)}`,
    )
  const approve = () =>
    void attempt(
      actions.approve.mutate(),
      () => overlays.notify('Approved'),
      'Could not approve the build',
    )
  const reject = async () => {
    try {
      await actions.reject.mutate(reason())
    } catch {
      // The sheet stays open and says that it failed.
      return
    }
    setRejecting(false)
    setReason('')
    overlays.notify('Rejected')
  }

  const explanation = () => answer(why.found, stopped())
  const mayExplain = () => writes() && why.offered()
  const explain = async () => {
    try {
      await why.explain.mutate(true)
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not explain the build'))
    }
  }

  const action = (): Act | undefined => {
    if (waitsForApproval()) {
      return build().approval?.can_decide
        ? {
            verb: 'Approve',
            pending: actions.approve.isPending,
            onAct: approve,
          }
        : undefined
    }
    if (!writes()) return undefined
    if (going()) {
      return {
        verb: 'Cancel',
        plain: true,
        pending: actions.cancel.isPending,
        onAct: () => void cancel(),
      }
    }
    if (build().status === 'succeeded') return undefined
    return {
      verb: 'Run again',
      pending: actions.runAgain.isPending,
      onAct: runAgain,
    }
  }
  const menu = (): Array<MenuItem> => {
    const commit = build().commit_sha
    const host = build().context?.repository_host_url
    const repository = build().context?.repository_full_name
    // A rehearsal's uploads are offered as its release, not as a retry.
    const retryable =
      writes() && !build().rehearsal ? (props.detail.retryable_steps ?? []) : []
    return [
      ...(waitsForApproval() && build().approval?.can_decide
        ? [{ title: 'Reject', onAct: () => setRejecting(true) }]
        : []),
      ...(waitsForApproval() && writes()
        ? [{ title: 'Cancel build', onAct: () => void cancel() }]
        : []),
      ...(stopped() && mayExplain() && !explanation()
        ? [{ title: 'Explain with AI', onAct: () => void explain() }]
        : []),
      ...retryable.map((step) => ({
        title: `Retry ${retryLabel(step)}`,
        onAct: () => retry(step),
      })),
      ...(writes() && build().status === 'succeeded'
        ? [{ title: 'Run again', onAct: runAgain }]
        : []),
      ...(commit && host && repository
        ? [
            {
              title: 'Open commit',
              onAct: () => {
                window.open(
                  `${host}/${repository}/commit/${commit}`,
                  '_blank',
                  'noopener',
                )
              },
            },
          ]
        : []),
      {
        title: 'Copy link',
        onAct: () =>
          void copyText(location.href).then((copied) =>
            overlays.notify(copied ? 'Link copied' : 'Could not copy the link'),
          ),
      },
      ...(hasLog()
        ? [
            {
              title: 'Download log',
              onAct: () =>
                saveText(
                  `build-${build().build_number}.log`,
                  logText(log.lines()),
                ),
            },
          ]
        : []),
    ]
  }

  const cause = (step: StepLog) => {
    const said = answer(hint, stopped())?.hint
    if (said && (!said.step || said.step === step.name)) return said.cause
    return failureLine(step)
  }
  const stepLog = (id: string) => steps().find((step) => step.name === id)

  return (
    <Page
      crumbs={crumbs(build())}
      title={build().commit_title ?? `Build #${build().build_number}`}
      state={verdict(
        build(),
        steps(),
        props.detail.queue,
        going() ? thisSecond() : nowSeconds(),
      )}
      facts={facts(build(), testsLine(answer(tests, !going())?.summary))}
      action={action()}
      menu={menu()}
    >
      <Show when={build().status === 'succeeded'}>
        <Released buildId={buildId()} />
        <Files files={answer(files)?.artifacts ?? []} />
      </Show>
      <Show when={explanation()}>
        {(written) => (
          <Why
            explanation={written()}
            mayAsk={mayExplain()}
            asking={why.explain.isPending}
            onAsk={() => void explain()}
          />
        )}
      </Show>
      <Show when={answer(tests, !going())}>
        {(results) => <FailedTests results={results()} />}
      </Show>
      <Steps
        of={buildId()}
        steps={timeline(
          steps(),
          build().started_at ?? undefined,
          going() ? thisSecond() : (build().finished_at ?? 0),
        )}
      >
        {(step) => (
          <Show when={stepLog(step().id)}>
            {(shown) => (
              <Show
                when={shown().lines.length > 0}
                fallback={
                  <Show
                    when={log.failed()}
                    fallback={
                      <Show when={!log.loading() && !going()}>
                        <Empty title="This step wrote nothing" />
                      </Show>
                    }
                  >
                    <Empty
                      title="The log did not load"
                      action={{ verb: 'Try again', onAct: log.retry }}
                    />
                  </Show>
                }
              >
                <Log
                  of={`${buildId()}:${step().id}`}
                  title={shown().title}
                  state={stepState(shown().status)}
                  took={took(step().duration)}
                  cause={cause(shown())}
                  lines={logLines(shown())}
                  live={shown().status === 'running'}
                />
              </Show>
            )}
          </Show>
        )}
      </Steps>
      <Show when={whole()}>
        {(all) => (
          <Log
            of={buildId()}
            title={all().title}
            state={stepState(all().status)}
            cause={cause(all())}
            lines={logLines(all())}
            live={going()}
          />
        )}
      </Show>
      <Show when={build().status !== 'succeeded'}>
        <Files files={answer(files)?.artifacts ?? []} />
      </Show>
      <Sheet
        open={rejecting()}
        title={`Reject build #${build().build_number}`}
        verb="Reject"
        pending={actions.reject.isPending}
        error={
          actions.reject.isError ? 'Could not reject the build' : undefined
        }
        onClose={() => setRejecting(false)}
        onDone={() => void reject()}
      >
        <Field
          kind="text"
          label="Reason"
          value={reason()}
          onChange={setReason}
        />
      </Sheet>
    </Page>
  )
}

function Loaded(props: { id: string }) {
  const found = useQuery(() => ({
    ...scoped(
      getBuildOptions({ client: client(), path: { build_id: props.id } }),
    ),
    refetchInterval: (query) =>
      query.state.data && isGoing(query.state.data.build)
        ? pollNow(GOING_POLL_MS)
        : false,
  }))
  return (
    <Show when={found.data}>
      {(detail) => (
        <Show
          when={isTester(session().role)}
          fallback={<BuildPage detail={detail()} />}
        >
          <Loading fallback={<Pending />}>
            <TesterBuild detail={detail()} />
          </Loading>
        </Show>
      )}
    </Show>
  )
}

/** Another build is another page: nothing typed or opened carries over. */
export default function BuildScreen() {
  const params = useParams()
  return (
    <Show when={params.buildId} keyed>
      {(id) => <Loaded id={id} />}
    </Show>
  )
}
