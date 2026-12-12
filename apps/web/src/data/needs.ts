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

const INCIDENT_SUFFIX = new Map<string, string>([
  ['expired', 'credential expired'],
  ['expiring', 'credential expires soon'],
  ['refresh_failed', 'credential could not be refreshed'],
  ['rejected', 'rejected its credential'],
  ['low_disk', 'is low on disk space'],
])

const joinMeta = (...parts: Array<string | undefined | null | false>) =>
  parts.filter(Boolean).join(' · ')
const waiting = (n: number) =>
  n === 1 ? '1 build waiting' : `${n} builds waiting`
const inDays = (at: number, now: number) => {
  const days = Math.max(1, Math.round((at - now) / DAY))
  return days === 1 ? 'expires tomorrow' : `expires in ${days} days`
}

function groupBy<T>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string | undefined,
): Map<string, Array<T>> {
  const map = new Map<string, Array<T>>()
  for (const item of items) {
    const key = keyOf(item)
    if (key === undefined) continue
    const bucket = map.get(key)
    if (bucket) bucket.push(item)
    else map.set(key, [item])
  }
  return map
}

/** Builds that wait on something a person has to fix, oldest first. */
export const blockedBuilds = (builds: ReadonlyArray<Build>): Array<Build> =>
  builds
    .filter((b) => ACTIVE.has(b.status) && b.runner_policy_block_reason)
    .sort((a, b) => a.queued_at - b.queued_at)

export const noRunnerNeed = (): Need => ({
  key: 'no-runner',
  is: 'bad',
  title: 'No runner is online',
  meta: 'Builds wait until one checks in',
  verb: 'Runners',
  href: links.runners(),
})

/**
 * An instance-wide pause is one cause with one fix, so it is one item; any
 * other block is one item per app.
 */
export function blockedNeeds(
  blocked: ReadonlyArray<Build>,
  now: number,
): Array<Need> {
  const found: Array<Need> = []
  const paused = blocked.filter(
    (b) => b.runner_policy_block_reason === 'instance_paused',
  )
  if (paused[0]) {
    found.push({
      key: 'instance-paused',
      is: 'bad',
      title: 'Mac builds are paused',
      meta: `${waiting(paused.length)} · ${span(now - paused[0].queued_at)}`,
      verb: 'Resume',
      href: links.runners(),
    })
  }
  for (const builds of groupBy(blocked, (b) =>
    b.runner_policy_block_reason === 'instance_paused'
      ? undefined
      : b.project_id,
  ).values()) {
    const oldest = builds[0]
    if (!oldest) continue
    const reason = oldest.runner_policy_block_reason
    found.push({
      key: `blocked-${oldest.project_id}`,
      is: 'bad',
      title: `${oldest.context?.project_name ?? oldest.project_id} builds are blocked`,
      here: 'Builds are blocked',
      meta: `${reason ? BLOCK_REASON[reason] : 'Waiting'} · ${waiting(builds.length)} · ${span(now - oldest.queued_at)}`,
      verb: 'Open',
      href: links.build(oldest.id),
      projectId: oldest.project_id,
    })
  }
  return found
}

/** One item per app whose newest verdict, in some pipeline, is a failure. */
export function failingNeeds(
  pipelines: ReadonlyArray<FailingPipelineInsights>,
  now: number,
): Array<Need> {
  return [
    ...groupBy(pipelines, (p) =>
      p.current_streak === 0 ? undefined : p.project_id,
    ).values(),
  ].flatMap((failing) => {
    const worst = failing[0]
    if (!worst) return []
    const streak =
      worst.current_streak > 1
        ? `failed ${worst.current_streak} in a row`
        : 'last build failed'
    const where =
      failing.length === 1
        ? `${worst.pipeline_name} ${streak}`
        : `${failing.length} pipelines failing`
    return [
      {
        key: `failing-${worst.project_id}`,
        is: 'bad',
        title: `${worst.project_name} builds are failing`,
        here: 'Builds are failing',
        meta: `${where} · #${worst.last_failed_build_number} · ${span(now - worst.last_failed_at)}`,
        verb: 'Open',
        href: links.build(worst.last_failed_build_id),
        projectId: worst.project_id,
      } satisfies Need,
    ]
  })
}

export const incidentNeed = (incident: OperatorIncident): Need => ({
  key: `incident-${incident.id}`,
  is: incident.severity === 'critical' ? 'bad' : 'need',
  title: `${incident.resource_name} ${INCIDENT_SUFFIX.get(incident.reason) ?? 'needs attention'}`,
  meta: incident.repair_action,
  verb: 'Fix',
  href: links.repair(incident.repair_url),
})

/**
 * Signing that stops working soon: 30 and 7 days ahead, and once expired.
 * A certificate and its profiles usually run out together, so what expires
 * in one identity in the same stretch is one item.
 */
export function signingNeeds(
  expiring: ReadonlyArray<SigningExpiry>,
  projectNames: ReadonlyMap<string, string>,
  now: number,
): Array<Need> {
  return [
    ...groupBy(
      expiring,
      (i) => `${i.projectId}:${i.identityName}:${i.band}`,
    ).entries(),
  ].flatMap(([key, items]) => {
    const first = items[0]
    if (!first) return []
    const app = projectNames.get(first.projectId) ?? 'An app'
    const when =
      first.band === 'expired' ? 'expired' : inDays(first.expiresAt, now)
    const profiles = items.filter((i) => i.what.startsWith('Profile')).length
    const alone = items.length === 1
    const what = alone
      ? `${first.what[0].toLowerCase()}${first.what.slice(1)}`
      : `${first.identityName} signing`
    const phrase = `${what} ${when}`
    return [
      {
        key: `signing-${alone ? first.key : key}`,
        is: first.band === 'month' ? 'need' : 'bad',
        title: `${app}: ${phrase}`,
        here: `${phrase[0].toUpperCase()}${phrase.slice(1)}`,
        meta: alone
          ? first.identityName
          : joinMeta(
              profiles < items.length && 'certificate',
              profiles === 1 && '1 profile',
              profiles > 1 && `${profiles} profiles`,
            ),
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
  now: number,
): Array<Need> {
  return expiring.map(({ release: r, expiresAt, band }) => {
    const when = band === 'expired' ? 'has expired' : inDays(expiresAt, now)
    const version = r.version_name
      ? `${r.version_name}${r.version_code == null ? '' : ` (${r.version_code})`}`
      : 'build'
    return {
      key: `testflight-${r.project_id}-${r.track}`,
      is: band === 'fortnight' ? 'need' : 'bad',
      title: `${r.project_name ?? 'An app'}: TestFlight ${version} ${when}`,
      here: `TestFlight ${version} ${when}`,
      meta: r.track,
      verb: 'Open',
      href: links.release(r.id),
      projectId: r.project_id,
    }
  })
}

/** One item per build testers wrote about in the last two days. */
export function feedbackNeeds(
  recent: ReadonlyArray<RecentFeedback>,
  now: number,
): Array<Need> {
  return [...groupBy(recent, (i) => i.feedback.build_id).entries()].map(
    ([buildId, notes]) => {
      const newest = notes.reduce((a, b) =>
        b.feedback.created_at > a.feedback.created_at ? b : a,
      )
      const count =
        notes.length === 1 ? 'a tester wrote' : `${notes.length} tester notes`
      const msg = newest.feedback.message.trim()
      const excerpt =
        msg.length > EXCERPT ? `${msg.slice(0, EXCERPT - 1)}…` : msg
      return {
        key: `feedback-${buildId}`,
        is: 'need',
        title: `${newest.project_name} #${newest.build_number}: ${count}`,
        here: `#${newest.build_number}: ${count}`,
        meta: `${excerpt} · ${span(now - newest.feedback.created_at)}`,
        verb: 'Read',
        href: links.build(buildId),
        projectId: newest.project_id,
      }
    },
  )
}

/** Builds and releases that wait for this person's approval. */
export const approvalNeeds = (
  inbox: ReadonlyArray<InboxItem>,
  now: number,
): Array<Need> =>
  inbox
    .filter((i) => i.kind === 'approval')
    .map((i) => ({
      key: `approval-${i.id}`,
      is: 'need',
      title: `${i.project_name}: ${i.title}`,
      here: i.title,
      meta: joinMeta(i.detail, span(now - i.at)),
      verb: 'Review',
      href: i.release_id
        ? links.release(i.release_id)
        : i.build_id
          ? links.build(i.build_id)
          : undefined,
      projectId: i.project_id,
    }))

/** Calls from agents that this person may approve or deny. */
export const agentNeeds = (
  requests: ReadonlyArray<ApprovalRequest>,
  now: number,
): Array<Need> =>
  requests
    .filter((r) => r.status === 'pending' && r.can_decide)
    .map((r) => ({
      key: `agent-${r.id}`,
      is: 'need',
      title: `${r.token_name} asks: ${r.summary}`,
      meta: joinMeta(r.project_name, span(now - r.created_at)),
      verb: 'Review',
      href: links.approval(r.id),
      projectId: r.project_id ?? undefined,
    }))

/** Broken things first, then what waits; each group keeps its order. */
export const ranked = (found: ReadonlyArray<Need>): Array<Need> => [
  ...found.filter((i) => i.is === 'bad'),
  ...found.filter((i) => i.is === 'need'),
]
