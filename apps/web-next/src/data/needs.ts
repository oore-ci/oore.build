// What needs someone now. One list feeds Home's "Needs you" and the dot on
// the Home link, so the two never disagree. Everything here is a plain
// function of answers the daemon gave; `use-needs.ts` asks the questions.
import type {
  ApprovalRequest,
  Build,
  FailingPipelineInsights,
  InboxItem,
  OperatorIncident,
  RecentFeedback,
  RunnerPolicyBlockReason,
} from '@oore/client/models'
import { links } from './links'
import type { SigningExpiry } from './signing-expiry'
import type { TestflightExpiry } from './testflight-expiry'
import { span } from './time'

export interface Need {
  key: string
  /** `bad`: something is broken or stopped. `need`: it waits for a person. */
  is: 'bad' | 'need'
  title: string
  /** The title on the app's own page, which already names the app. */
  here?: string
  meta: string
  /** The one thing to do about it, and where. Absent until that screen exists. */
  verb: string
  href: string | undefined
  /** The app it is about, when it is about one. */
  projectId?: string
}

const DAY = 86_400

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}
const EXCERPT = 90

const ACTIVE = new Set<Build['status']>([
  'queued',
  'scheduled',
  'assigned',
  'running',
])

const BLOCK_REASON = {
  instance_paused: 'Direct runner paused',
  repository_unavailable: "Oore can't check out the source",
} satisfies Record<RunnerPolicyBlockReason, string>

/** Builds that wait on something a person has to fix, oldest first. */
export function blockedBuilds(builds: ReadonlyArray<Build>): Array<Build> {
  return builds
    .filter(
      (build) => ACTIVE.has(build.status) && build.runner_policy_block_reason,
    )
    .sort((a, b) => a.queued_at - b.queued_at)
}

function waiting(count: number): string {
  return count === 1 ? '1 build waiting' : `${count} builds waiting`
}

export function noRunnerNeed(): Need {
  return {
    key: 'no-runner',
    is: 'bad',
    title: 'No runner is online',
    meta: 'Builds wait until one checks in',
    verb: 'Runners',
    href: links.runners(),
  }
}

/**
 * An instance-wide pause is one cause with one fix, so it is one item; any
 * other block is one item per app.
 */
export function blockedNeeds(
  blocked: ReadonlyArray<Build>,
  nowSeconds: number,
): Array<Need> {
  const found: Array<Need> = []
  const paused = blocked.filter(
    (build) => build.runner_policy_block_reason === 'instance_paused',
  )
  const firstPaused = paused[0]
  if (firstPaused) {
    found.push({
      key: 'instance-paused',
      is: 'bad',
      title: 'Mac builds are paused',
      meta: `${waiting(paused.length)} · ${span(nowSeconds - firstPaused.queued_at)}`,
      verb: 'Resume',
      href: links.runners(),
    })
  }

  const byProject = new Map<string, Array<Build>>()
  for (const build of blocked) {
    if (build.runner_policy_block_reason === 'instance_paused') continue
    byProject.set(build.project_id, [
      ...(byProject.get(build.project_id) ?? []),
      build,
    ])
  }
  for (const builds of byProject.values()) {
    const oldest = builds[0]
    if (!oldest) continue
    const reason = oldest.runner_policy_block_reason
    found.push({
      key: `blocked-${oldest.project_id}`,
      is: 'bad',
      title: `${oldest.context?.project_name ?? oldest.project_id} builds are blocked`,
      here: 'Builds are blocked',
      meta: `${reason ? BLOCK_REASON[reason] : 'Waiting'} · ${waiting(builds.length)} · ${span(nowSeconds - oldest.queued_at)}`,
      verb: 'Open',
      href: links.build(oldest.id),
      projectId: oldest.project_id,
    })
  }
  return found
}

function streak(pipeline: FailingPipelineInsights): string {
  return pipeline.current_streak > 1
    ? `failed ${pipeline.current_streak} in a row`
    : 'last build failed'
}

/** One item per app whose newest verdict, in some pipeline, is a failure. */
export function failingNeeds(
  pipelines: ReadonlyArray<FailingPipelineInsights>,
  nowSeconds: number,
): Array<Need> {
  const byProject = new Map<string, Array<FailingPipelineInsights>>()
  for (const pipeline of pipelines) {
    if (pipeline.current_streak === 0) continue
    byProject.set(pipeline.project_id, [
      ...(byProject.get(pipeline.project_id) ?? []),
      pipeline,
    ])
  }
  return [...byProject.values()].flatMap((failing) => {
    // The daemon ranks the longest streak first.
    const worst = failing[0]
    if (!worst) return []
    const where =
      failing.length === 1
        ? `${worst.pipeline_name} ${streak(worst)}`
        : `${failing.length} pipelines failing`
    return [
      {
        key: `failing-${worst.project_id}`,
        is: 'bad',
        title: `${worst.project_name} builds are failing`,
        here: 'Builds are failing',
        meta: `${where} · #${worst.last_failed_build_number} · ${span(nowSeconds - worst.last_failed_at)}`,
        verb: 'Open',
        href: links.build(worst.last_failed_build_id),
        projectId: worst.project_id,
      } satisfies Need,
    ]
  })
}

function incidentTitle(incident: OperatorIncident): string {
  switch (incident.reason) {
    case 'expired':
      return `${incident.resource_name} credential expired`
    case 'expiring':
      return `${incident.resource_name} credential expires soon`
    case 'refresh_failed':
      return `${incident.resource_name} credential could not be refreshed`
    case 'rejected':
      return `${incident.resource_name} rejected its credential`
    case 'low_disk':
      return `${incident.resource_name} is low on disk space`
    default:
      return `${incident.resource_name} needs attention`
  }
}

export function incidentNeed(incident: OperatorIncident): Need {
  return {
    key: `incident-${incident.id}`,
    is: incident.severity === 'critical' ? 'bad' : 'need',
    title: incidentTitle(incident),
    meta: incident.repair_action,
    verb: 'Fix',
    href: links.repair(incident.repair_url),
  }
}

function inDays(expiresAt: number, nowSeconds: number): string {
  const days = Math.max(1, Math.round((expiresAt - nowSeconds) / DAY))
  return days === 1 ? 'expires tomorrow' : `expires in ${days} days`
}

/**
 * Signing that stops working soon: 30 and 7 days ahead, and once expired.
 * A certificate and its profiles usually run out together, so what expires
 * in one identity in the same stretch is one item.
 */
export function signingNeeds(
  expiring: ReadonlyArray<SigningExpiry>,
  projectNames: ReadonlyMap<string, string>,
  nowSeconds: number,
): Array<Need> {
  const byIdentity = new Map<string, Array<SigningExpiry>>()
  for (const item of expiring) {
    const key = `${item.projectId}:${item.identityName}:${item.band}`
    byIdentity.set(key, [...(byIdentity.get(key) ?? []), item])
  }
  return [...byIdentity.entries()].flatMap(([key, items]) => {
    // Soonest first, as `signingExpiries` lists them.
    const first = items[0]
    if (!first) return []
    const app = projectNames.get(first.projectId) ?? 'An app'
    const when =
      first.band === 'expired' ? 'expired' : inDays(first.expiresAt, nowSeconds)
    const profiles = items.filter((item) => item.what.startsWith('Profile'))
    const alone = items.length === 1
    const what = alone
      ? `${first.what.charAt(0).toLowerCase()}${first.what.slice(1)}`
      : `${first.identityName} signing`
    const parts = [
      profiles.length < items.length ? 'certificate' : '',
      profiles.length === 1 ? '1 profile' : '',
      profiles.length > 1 ? `${profiles.length} profiles` : '',
    ].filter(Boolean)
    return [
      {
        key: `signing-${alone ? first.key : key}`,
        is: first.band === 'month' ? 'need' : 'bad',
        title: `${app}: ${what} ${when}`,
        here: sentence(`${what} ${when}`),
        meta: alone ? first.identityName : parts.join(' · '),
        verb: 'Replace',
        href: links.appSigning(first.projectId),
        projectId: first.projectId,
      } satisfies Need,
    ]
  })
}

/** TestFlight builds testers are about to lose, or just lost. */
export function testflightNeeds(
  expiring: ReadonlyArray<TestflightExpiry>,
  nowSeconds: number,
): Array<Need> {
  return expiring.map(({ release, expiresAt, band }) => {
    const when =
      band === 'expired' ? 'has expired' : inDays(expiresAt, nowSeconds)
    const code =
      release.version_code === null || release.version_code === undefined
        ? ''
        : ` (${release.version_code})`
    const version = release.version_name
      ? `${release.version_name}${code}`
      : 'build'
    return {
      key: `testflight-${release.project_id}-${release.track}`,
      is: band === 'fortnight' ? 'need' : 'bad',
      title: `${release.project_name ?? 'An app'}: TestFlight ${version} ${when}`,
      here: `TestFlight ${version} ${when}`,
      meta: release.track,
      verb: 'Open',
      href: links.release(release.id),
      projectId: release.project_id,
    }
  })
}

/** One item per build testers wrote about in the last two days. */
export function feedbackNeeds(
  recent: ReadonlyArray<RecentFeedback>,
  nowSeconds: number,
): Array<Need> {
  const byBuild = new Map<string, Array<RecentFeedback>>()
  for (const item of recent) {
    const id = item.feedback.build_id
    byBuild.set(id, [...(byBuild.get(id) ?? []), item])
  }
  return [...byBuild.entries()].map(([buildId, notes]) => {
    const newest = notes.reduce((a, b) =>
      b.feedback.created_at > a.feedback.created_at ? b : a,
    )
    const count =
      notes.length === 1 ? 'a tester wrote' : `${notes.length} tester notes`
    const message = newest.feedback.message.trim()
    const excerpt =
      message.length > EXCERPT ? `${message.slice(0, EXCERPT - 1)}…` : message
    return {
      key: `feedback-${buildId}`,
      is: 'need',
      title: `${newest.project_name} #${newest.build_number}: ${count}`,
      here: `#${newest.build_number}: ${count}`,
      meta: `${excerpt} · ${span(nowSeconds - newest.feedback.created_at)}`,
      verb: 'Read',
      href: links.build(buildId),
      projectId: newest.project_id,
    }
  })
}

/** Builds and releases that wait for this person's approval. */
export function approvalNeeds(
  inbox: ReadonlyArray<InboxItem>,
  nowSeconds: number,
): Array<Need> {
  return inbox
    .filter((item) => item.kind === 'approval')
    .map((item) => ({
      key: `approval-${item.id}`,
      is: 'need',
      title: `${item.project_name}: ${item.title}`,
      here: item.title,
      meta: [item.detail, span(nowSeconds - item.at)]
        .filter(Boolean)
        .join(' · '),
      verb: 'Review',
      href: item.release_id
        ? links.release(item.release_id)
        : item.build_id
          ? links.build(item.build_id)
          : undefined,
      projectId: item.project_id,
    }))
}

/** Calls from agents that this person may approve or deny. */
export function agentNeeds(
  requests: ReadonlyArray<ApprovalRequest>,
  nowSeconds: number,
): Array<Need> {
  return requests
    .filter((request) => request.status === 'pending' && request.can_decide)
    .map((request) => ({
      key: `agent-${request.id}`,
      is: 'need',
      title: `${request.token_name} asks: ${request.summary}`,
      meta: [request.project_name, span(nowSeconds - request.created_at)]
        .filter(Boolean)
        .join(' · '),
      verb: 'Review',
      href: links.approval(request.id),
      projectId: request.project_id ?? undefined,
    }))
}

/** Broken things first, then what waits; each group keeps its order. */
export function ranked(found: ReadonlyArray<Need>): Array<Need> {
  return [
    ...found.filter((item) => item.is === 'bad'),
    ...found.filter((item) => item.is === 'need'),
  ]
}
