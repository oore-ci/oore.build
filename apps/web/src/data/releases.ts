// A release in words: where it stands in the store, what happens next, and
// what each action does. The wording follows apps/web/src/lib/releases.ts.
import type {
  Release,
  ReleaseAction,
  ReleaseHistoryEntry,
  ReleaseState,
} from '@oore/client/models'

const STATE = {
  uploading: 'Uploading',
  processing: 'Processing',
  blocked: 'Blocked',
  in_review: 'In review',
  approved: 'Approved',
  rejected: 'Rejected',
  rolling: 'Rolling out',
  paused: 'Paused',
  halted: 'Halted',
  complete: 'Complete',
  failed: 'Failed',
} satisfies Record<ReleaseState, string>

const PLAY_TRACK = new Map([
  ['internal', 'internal testing'],
  ['alpha', 'closed testing'],
  ['closed', 'closed testing'],
  ['beta', 'open testing'],
  ['open', 'open testing'],
  ['production', 'production'],
])

/** A release still moving or waiting on someone. */
export const isLive = (r: Pick<Release, 'state'>): boolean =>
  r.state !== 'complete' && r.state !== 'failed'

/** The store's last refusal while Oore moves a live release forward. */
export const storeError = (
  r: Pick<Release, 'state' | 'store_error'>,
): string | undefined =>
  r.store_error && isLive(r) ? r.store_error : undefined

/** `WAITING_FOR_REVIEW` reads "Waiting for review". */
function storeStatus(
  r: Pick<Release, 'state' | 'store_status'>,
): string | undefined {
  if (!r.store_status || !isLive(r)) return undefined
  const words = r.store_status
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .join(' ')
  return words ? `${words[0].toUpperCase()}${words.slice(1)}` : undefined
}

export const percent = (fraction: number): string =>
  `${Math.round(fraction * 10_000) / 100}%`

export function versionLabel(
  r: Pick<Release, 'version_code' | 'version_name'>,
): string {
  const name = r.version_name ?? 'Unversioned'
  return r.version_code == null ? name : `${name} (${r.version_code})`
}

/** Where a release goes, in the store's words: "TestFlight · Beta". */
export function destination(r: Pick<Release, 'store' | 'track'>): string {
  if (r.store === 'app_store') {
    return r.track === 'app_store' ? 'App Store' : `TestFlight · ${r.track}`
  }
  return `Google Play · ${PLAY_TRACK.get(r.track) ?? r.track}`
}

/** A track as a row names it: "Production", "TestFlight · Beta". */
export function trackTitle(r: Pick<Release, 'store' | 'track'>): string {
  if (r.store === 'app_store') return destination(r)
  const name = PLAY_TRACK.get(r.track) ?? r.track
  return `${name[0].toUpperCase()}${name.slice(1)}`
}

/** The state in a word or two; the store's own while it reviews. */
export function stateLabel(r: Release): string {
  if (r.state === 'blocked') return STATE.blocked
  if (storeError(r)) return 'Needs attention'
  if (r.awaiting_approval) return 'Waiting for approval'
  const status = storeStatus(r)
  return r.state === 'in_review' && status ? status : STATE[r.state]
}

const BAD_STATES = new Set<ReleaseState>([
  'rejected',
  'failed',
  'halted',
  'blocked',
])

/** How a list draws the release: broken, waiting on you, moving, or done. */
export function releaseState(
  r: Release,
): 'bad' | 'need' | 'ok' | 'run' | 'wait' {
  if (BAD_STATES.has(r.state) || r.health === 'breached' || storeError(r))
    return 'bad'
  if (r.awaiting_approval || r.store_status === 'PENDING_DEVELOPER_RELEASE')
    return 'need'
  if (r.state === 'complete') return 'ok'
  return r.state === 'paused' ? 'wait' : 'run'
}

function soon(at: number, now: number): string {
  const s = at - now
  if (s <= 60) return 'any moment'
  if (s < 3600) return `in ${Math.round(s / 60)}m`
  if (s < 86_400) return `in ${Math.round(s / 3600)}h`
  return `in ${Math.round(s / 86_400)}d`
}

const APPLE_REVIEW = new Map([
  ['IN_REVIEW', 'Apple is reviewing it'],
  ['IN_BETA_REVIEW', 'Apple is reviewing it'],
  ['PENDING_DEVELOPER_RELEASE', 'Release it in App Store Connect'],
  ['READY_FOR_REVIEW', 'Submit it for review in App Store Connect'],
  ['PREPARE_FOR_SUBMISSION', 'Submit it for review in App Store Connect'],
])

/** One line on what happens next, without opening the release. */
export function nextStep(r: Release, now: number): string {
  const apple = r.store === 'app_store'
  if (r.state === 'blocked') {
    return apple
      ? 'Fix it in App Store Connect'
      : 'Send it for review in Play Console'
  }
  if (r.state === 'rejected') return 'Fix and resubmit'
  if (r.state === 'approved') {
    return r.store_status === 'PENDING_DEVELOPER_RELEASE'
      ? 'Approved; release it when ready'
      : 'Approved; releasing soon'
  }
  if (storeError(r)) {
    return apple
      ? 'Fix the issue in App Store Connect'
      : 'Fix the issue in the store'
  }
  if (r.awaiting_approval) return 'Waiting for approval'
  switch (r.state) {
    case 'uploading':
      return 'Uploading to the store'
    case 'processing':
      return apple ? 'Apple is processing the build' : 'Store is processing'
    case 'in_review':
      return !apple
        ? 'Waiting for store review'
        : (APPLE_REVIEW.get(r.store_status ?? '') ??
            "In Apple's queue; review hasn't started")
    case 'paused':
      return `Held at ${percent(r.rollout_fraction)} until resumed`
    case 'halted':
      return 'Stopped for new users until resumed'
    case 'complete':
      return 'Live for all users'
    case 'failed':
      return 'Release failed'
    case 'rolling': {
      if (!apple && r.auto_rollout === false)
        return 'No schedule; raise it when ready'
      if (r.next_fraction == null) return 'Waiting to complete'
      const target = percent(r.next_fraction)
      return r.next_step_at
        ? `${target} ${soon(r.next_step_at, now)}`
        : `Next: ${target}`
    }
  }
}

/** One line for a list: how far it is and what comes next. */
export function standing(r: Release, now: number): string {
  const share = percent(r.rollout_fraction)
  if (r.state === 'rolling') return `${share} · ${nextStep(r, now)}`
  if (r.state === 'halted') {
    const crashes = crashLine(r)
    return crashes
      ? `Halted at ${share} · Crash rate ${crashes}`
      : `Halted at ${share}`
  }
  if (r.state === 'paused') return `Paused at ${share}`
  if (r.state === 'blocked' || r.state === 'rejected') {
    return `${STATE[r.state]} · ${nextStep(r, now)}`
  }
  return nextStep(r, now)
}

/** The newest release on each track of each store, and the ones before. */
export function byTrack(releases: ReadonlyArray<Release>) {
  const seen = new Set<string>()
  const current: Array<Release> = []
  const earlier: Array<Release> = []
  for (const r of releases.toSorted((a, b) => b.created_at - a.created_at)) {
    const key = `${r.store}:${r.track}`
    if (seen.has(key)) earlier.push(r)
    else {
      seen.add(key)
      current.push(r)
    }
  }
  return {
    appStore: current.filter((r) => r.store === 'app_store'),
    play: current.filter((r) => r.store === 'google_play'),
    earlier,
  }
}

/** The steps still ahead, in a line: "50%, 100% every 24h". */
export function schedule(r: Release): string | undefined {
  if (r.auto_rollout === false) return undefined
  const ahead = (r.policy.steps ?? []).filter((s) => s > r.rollout_fraction)
  if (!ahead.length) return undefined
  const shares = ahead.map(percent).join(', ')
  return r.policy.interval_hours
    ? `${shares} every ${r.policy.interval_hours}h`
    : shares
}

/** The store's own words on why a release is stuck, a line each. */
export function storeSaid(r: Release): Array<string> {
  const said =
    storeError(r) ?? (r.state === 'complete' ? undefined : r.state_reason)
  return said ? said.split('\n').filter((line) => line.trim()) : []
}

/** Crash rate beside the rate that halts the rollout: "0.4%, limit 2%". */
export function crashLine(r: Release): string | undefined {
  if (r.crash_rate == null) return undefined
  const rate = percent(r.crash_rate)
  return r.crash_rate_threshold
    ? `${rate}, limit ${percent(r.crash_rate_threshold)}`
    : rate
}

/** Actions in the order a person reaches for them; the first leads. */
const ORDER: Array<ReleaseAction> = [
  'approve',
  'release_now',
  'resubmit',
  'retry',
  'mark_sent_for_review',
  'raise',
  'resume',
  'pause',
  'complete',
  'attach_schedule',
  'detach_schedule',
  'pull_from_review',
  'mark_rejected',
  'halt',
]

export interface ActionCopy {
  verb: string
  /** The line shown once the daemon has done it. */
  done: string
  /** Asked before it is done. Absent where the action asks for a number. */
  ask?: { title: string; consequence: (release: Release) => string }
}

const ask = (
  verb: string,
  done: string,
  title: string,
  consequence: (r: Release) => string,
): ActionCopy => ({ verb, done, ask: { title, consequence } })

const store = (r: Release) =>
  r.store === 'app_store' ? 'App Store Connect' : 'Play Console'

export const ACTIONS = {
  approve: ask(
    'Approve',
    'Release approved',
    'Approve release?',
    (r) =>
      `${versionLabel(r)} continues to ${destination(r).replace(' · ', ' ')}.`,
  ),
  raise: { verb: 'Update rollout', done: 'Rollout updated' },
  resume: ask(
    'Resume',
    'Rollout resumed',
    'Resume rollout?',
    (r) =>
      `${versionLabel(r)} continues its schedule from ${percent(r.rollout_fraction)}.`,
  ),
  pause: ask(
    'Pause',
    'Rollout paused',
    'Pause rollout?',
    (r) =>
      `${versionLabel(r)} stays at ${percent(r.rollout_fraction)} until resumed.`,
  ),
  complete: ask(
    'Release to everyone',
    'Released to everyone',
    'Release to everyone?',
    (r) => `${versionLabel(r)} goes to 100% of ${r.track} users.`,
  ),
  halt: ask(
    'Halt rollout',
    'Rollout halted',
    'Halt rollout?',
    (r) =>
      `New users stop getting ${versionLabel(r)}; people who updated keep it.`,
  ),
  retry: { verb: 'Check again now', done: 'Checking the store again' },
  release_now: ask(
    'Release now',
    'Release requested',
    'Release on the App Store now?',
    (r) => `${versionLabel(r)} goes live once Apple processes the request.`,
  ),
  resubmit: ask(
    'Resubmit for review',
    'Resubmitted for review',
    'Resubmit for review?',
    (r) => `${versionLabel(r)} goes back to App Review with the same build.`,
  ),
  pull_from_review: ask(
    'Pull from review',
    'Pulled from review',
    'Pull from review?',
    (r) =>
      `${versionLabel(r)} leaves App Review and waits to be submitted again.`,
  ),
  mark_sent_for_review: ask(
    'Mark sent for review',
    'Marked as sent for review',
    'Did you send it for review?',
    (r) => `Oore follows ${versionLabel(r)} once it is sent in ${store(r)}.`,
  ),
  mark_rejected: ask(
    'Mark rejected',
    'Marked as rejected',
    'Did Google reject it?',
    (r) => `Records that Google Play rejected ${versionLabel(r)}.`,
  ),
  attach_schedule: ask(
    'Manage rollout with Oore',
    'Oore manages this rollout now',
    'Manage this rollout with Oore?',
    (r) =>
      `Oore raises ${versionLabel(r)} on its schedule and halts it on crash spikes.`,
  ),
  detach_schedule: ask(
    'Stop scheduled steps',
    'Schedule detached',
    'Stop scheduled steps?',
    (r) =>
      `${versionLabel(r)} stays at ${percent(r.rollout_fraction)} until someone raises it.`,
  ),
} satisfies Record<ReleaseAction, ActionCopy>

/** Actions that stop or undo something are never the page's way forward. */
const STOPS = new Set<ReleaseAction>([
  'halt',
  'pause',
  'pull_from_review',
  'mark_rejected',
  'detach_schedule',
])

/** What the daemon allows now, in order; the first that moves it on leads. */
export function offered(r: Release) {
  const allowed = ORDER.filter((a) => r.allowed_actions.includes(a))
  const lead = allowed.find((a) => !STOPS.has(a))
  return { lead, rest: allowed.filter((a) => a !== lead) }
}

/** Why a typed rollout share cannot be sent, or nothing when it can. */
export function rolloutError(
  share: number,
  currentFraction: number,
): string | undefined {
  const current = Math.round(currentFraction * 10_000) / 100
  if (!Number.isFinite(share)) return 'Enter a number'
  if (share <= current) return `Enter more than the current ${current}%`
  return share > 100 ? 'Enter 100% or less' : undefined
}

/** What one history entry changed: "5% to 20%", "Rolling out". */
export function historyTitle(e: ReleaseHistoryEntry): string {
  const [from, to] = [e.from_fraction, e.to_fraction]
  if (from != null && to != null && from !== to) {
    return `${percent(from)} to ${percent(to)}`
  }
  return e.from_state ? STATE[e.to_state] : 'Created'
}
