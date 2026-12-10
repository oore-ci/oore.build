import type {
  Build,
  BuildQueueEstimate,
  BuildQueueSnapshot,
  BuildStatus,
  ListRunnersResponse,
  RunnerPolicyBlockReason,
} from '@oore/client/models'
import type { StateName } from '../kit'
// The file itself, not the kit's index: this module also runs in tests,
// where nothing draws.
import { took } from '../kit/took'
import { stepTitle, type StepLog } from './steps'
import { ago, span } from './time'

/** How a build's status reads as the one state glyph. */
export function buildState(status: BuildStatus): StateName {
  switch (status) {
    case 'succeeded':
      return 'ok'
    case 'running':
    case 'assigned':
      return 'run'
    case 'queued':
    case 'scheduled':
      return 'wait'
    case 'failed':
    case 'timed_out':
    case 'expired':
      return 'bad'
    case 'canceled':
      return 'skip'
  }
}

function isRunning(build: Build): boolean {
  return build.status === 'running' || build.status === 'assigned'
}

/** Can this build still change: is it waiting or running? */
export function isGoing(build: Build): boolean {
  return (
    isRunning(build) ||
    build.status === 'queued' ||
    build.status === 'scheduled'
  )
}

/**
 * Builds that are moving: running ones first, then the queue in the order it
 * will run. A blocked build is not moving; it is listed under "Needs you".
 */
export function inProgress(builds: ReadonlyArray<Build>): Array<Build> {
  return movingFirst(
    builds.filter((build) => !build.runner_policy_block_reason),
  )
}

/** "Running 3m", "Queued 1m", "Waiting for approval 4m". */
export function progress(build: Build, nowSeconds: number): string {
  if (isRunning(build)) {
    return `Running ${span(nowSeconds - (build.started_at ?? build.queued_at))}`
  }
  if (build.approval?.state === 'pending') {
    return `Waiting for approval ${span(nowSeconds - build.approval.requested_at)}`
  }
  return `Queued ${span(nowSeconds - build.queued_at)}`
}

/** What a build is, in the words its author gave it. */
export function buildTitle(build: Build): string {
  return `#${build.build_number} ${build.commit_title ?? build.context?.pipeline_name ?? build.trigger_type}`
}

/**
 * The line under "Home": what the instance is doing right now. Parts with
 * nothing to say are left out, and so is the whole line.
 */
export function workload(
  queue: BuildQueueSnapshot | undefined,
  runners: ListRunnersResponse | undefined,
): string | undefined {
  const parts = [
    queue?.running ? `${queue.running} running` : '',
    queue?.waiting ? `${queue.waiting} queued` : '',
    queue?.awaiting_approval
      ? `${queue.awaiting_approval} waiting for approval`
      : '',
    runners?.total
      ? `${runners.online_total} of ${runners.total} ${runners.total === 1 ? 'runner' : 'runners'} online`
      : '',
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

export const BLOCK_REASON = {
  instance_paused: 'Direct runner paused',
  repository_unavailable: 'Source unavailable',
} satisfies Record<RunnerPolicyBlockReason, string>

export interface Verdict {
  is: StateName
  text: string
  meta: string | undefined
}

const SECOND = 1000

function ahead(queue: BuildQueueEstimate): string {
  const place =
    queue.ahead === 0
      ? 'Next to run'
      : `Behind ${queue.ahead} ${queue.ahead === 1 ? 'build' : 'builds'}`
  return queue.estimated_wait_seconds
    ? `${place} · about ${span(queue.estimated_wait_seconds)}`
    : place
}

/**
 * The one line under a build's title: where it stands and for how long.
 * `steps` names the step it is in, or the one it stopped at.
 */
export function verdict(
  build: Build,
  steps: ReadonlyArray<StepLog>,
  queue: BuildQueueEstimate | null | undefined,
  nowSeconds: number,
): Verdict {
  const is = buildState(build.status)
  const when = ago(nowSeconds - (build.finished_at ?? build.updated_at))
  const ran =
    build.started_at && build.finished_at
      ? took((build.finished_at - build.started_at) * SECOND)
      : undefined
  const stoppedAt = steps.find(
    (step) => step.status === 'failed' || step.status === 'timed_out',
  )?.title

  if (isRunning(build)) {
    const now = steps.find((step) => step.status === 'running')?.title
    return {
      is,
      text: now ? `Running ${now}` : 'Starting',
      meta: build.started_at
        ? took(Math.max(0, nowSeconds - build.started_at) * SECOND)
        : undefined,
    }
  }
  if (isGoing(build)) {
    if (build.runner_policy_block_reason) {
      return {
        is: 'bad',
        text: `Blocked: ${BLOCK_REASON[build.runner_policy_block_reason]}`,
        meta: `Queued ${ago(nowSeconds - build.queued_at)}`,
      }
    }
    if (build.approval?.state === 'pending') {
      return {
        is: 'need',
        text: 'Waiting for approval',
        meta: span(nowSeconds - build.approval.requested_at),
      }
    }
    return {
      is,
      text: 'Queued',
      meta: queue ? ahead(queue) : span(nowSeconds - build.queued_at),
    }
  }
  switch (build.status) {
    case 'succeeded':
      return {
        is,
        text: 'Succeeded',
        meta: ran ? `in ${ran} · ${when}` : when,
      }
    case 'failed':
    case 'timed_out': {
      const how = build.status === 'failed' ? 'Failed' : 'Timed out'
      return {
        is,
        text: stoppedAt ? `${how} at ${stoppedAt}` : how,
        meta: ran ? `after ${ran} · ${when}` : when,
      }
    }
    case 'canceled':
      return {
        is,
        text: build.superseded_by
          ? `Replaced by #${build.superseded_by.build_number}`
          : 'Canceled',
        meta: when,
      }
    default:
      return { is, text: 'Expired', meta: when }
  }
}

/** Running builds, then the queue in the order it will run. */
export function movingFirst(builds: ReadonlyArray<Build>): Array<Build> {
  return [
    ...builds
      .filter(isRunning)
      .sort((a, b) => (a.started_at ?? 0) - (b.started_at ?? 0)),
    ...builds
      .filter((build) => isGoing(build) && !isRunning(build))
      .sort((a, b) => a.queued_at - b.queued_at),
  ]
}

/** The glyph for a build in a list: what it is, or what it waits on. */
export function listState(build: Build): StateName {
  if (isGoing(build)) {
    if (build.runner_policy_block_reason) return 'bad'
    if (build.approval?.state === 'pending') return 'need'
  }
  return buildState(build.status)
}

export interface Outcome {
  /** What went wrong, drawn in red. */
  bad: string | undefined
  rest: string
}

/** How a finished build ended, for the end of its row in a list. */
export function outcome(build: Build, nowSeconds: number): Outcome {
  const when = ago(nowSeconds - (build.finished_at ?? build.updated_at))
  switch (build.status) {
    case 'failed':
    case 'timed_out': {
      const results = build.step_results ?? []
      const at = results.find(
        (step) => step.status === 'failed' || step.status === 'timed_out',
      )
      const how = build.status === 'failed' ? 'Failed' : 'Timed out'
      return {
        bad: at
          ? `${how} at ${stepTitle(
              at.name,
              results.map((step) => step.name),
            )}`
          : how,
        rest: when,
      }
    }
    case 'succeeded':
      return {
        bad: undefined,
        rest:
          build.started_at && build.finished_at
            ? `${took((build.finished_at - build.started_at) * SECOND)} · ${when}`
            : when,
      }
    case 'canceled':
      return {
        bad: undefined,
        rest: build.superseded_by
          ? `Replaced by #${build.superseded_by.build_number} · ${when}`
          : `Canceled · ${when}`,
      }
    default:
      return { bad: 'Expired', rest: when }
  }
}

/** Trigger names as the daemon writes them, in words: "tag push". */
export function inWords(value: string): string {
  return value.replace(/[_-]+/g, ' ')
}
