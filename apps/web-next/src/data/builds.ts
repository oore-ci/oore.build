import type {
  Build,
  BuildQueueSnapshot,
  BuildStatus,
  ListRunnersResponse,
} from '@oore/client/models'
import type { StateName } from '../kit'
import { span } from './time'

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

function isActive(build: Build): boolean {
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
  const moving = builds.filter(
    (build) => isActive(build) && !build.runner_policy_block_reason,
  )
  return [
    ...moving
      .filter(isRunning)
      .sort((a, b) => (a.started_at ?? 0) - (b.started_at ?? 0)),
    ...moving
      .filter((build) => !isRunning(build))
      .sort((a, b) => a.queued_at - b.queued_at),
  ]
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
