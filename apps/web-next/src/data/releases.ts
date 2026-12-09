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
export function isLive(release: Pick<Release, 'state'>): boolean {
  return release.state !== 'complete' && release.state !== 'failed'
}

/** The store's last refusal while Oore moves a live release forward. */
export function storeError(
  release: Pick<Release, 'state' | 'store_error'>,
): string | undefined {
  return release.store_error && isLive(release)
    ? release.store_error
    : undefined
}

/** `WAITING_FOR_REVIEW` reads "Waiting for review". */
function storeStatus(
  release: Pick<Release, 'state' | 'store_status'>,
): string | undefined {
  const code = release.store_status
  if (!code || !isLive(release)) return undefined
  const words = code.toLowerCase().split('_').filter(Boolean).join(' ')
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : undefined
}

export function percent(fraction: number): string {
  return `${Math.round(fraction * 10_000) / 100}%`
}

export function versionLabel(
  release: Pick<Release, 'version_code' | 'version_name'>,
): string {
  const name = release.version_name ?? 'Unversioned'
  return release.version_code === null || release.version_code === undefined
    ? name
    : `${name} (${release.version_code})`
}

/** Where a release goes, in the store's words: "TestFlight · Beta". */
export function destination(release: Pick<Release, 'store' | 'track'>): string {
  if (release.store === 'app_store') {
    return release.track === 'app_store'
      ? 'App Store'
      : `TestFlight · ${release.track}`
  }
  return `Google Play · ${PLAY_TRACK.get(release.track) ?? release.track}`
}

/** A track as a row names it: "Production", "TestFlight · Beta". */
export function trackTitle(release: Pick<Release, 'store' | 'track'>): string {
  if (release.store === 'app_store') {
    return release.track === 'app_store'
      ? 'App Store'
      : `TestFlight · ${release.track}`
  }
  const name = PLAY_TRACK.get(release.track) ?? release.track
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`
}

/** The state in a word or two; the store's own while it reviews. */
export function stateLabel(release: Release): string {
  if (release.state === 'blocked') return STATE.blocked
  if (storeError(release)) return 'Needs attention'
  if (release.awaiting_approval) return 'Waiting for approval'
  const status = storeStatus(release)
  if (release.state === 'in_review' && status) return status
  return STATE[release.state]
}

/** How a list draws the release: broken, waiting on you, moving, or done. */
export function releaseState(
  release: Release,
): 'bad' | 'need' | 'ok' | 'run' | 'wait' {
  if (
    release.state === 'rejected' ||
    release.state === 'failed' ||
    release.state === 'halted' ||
    release.state === 'blocked' ||
    release.health === 'breached' ||
    storeError(release)
  ) {
    return 'bad'
  }
  if (
    release.awaiting_approval ||
    release.store_status === 'PENDING_DEVELOPER_RELEASE'
  ) {
    return 'need'
  }
  if (release.state === 'complete') return 'ok'
  return release.state === 'paused' ? 'wait' : 'run'
}

function soon(at: number, nowSeconds: number): string {
  const seconds = at - nowSeconds
  if (seconds <= 60) return 'any moment'
  if (seconds < 3600) return `in ${Math.round(seconds / 60)}m`
  if (seconds < 86_400) return `in ${Math.round(seconds / 3600)}h`
  return `in ${Math.round(seconds / 86_400)}d`
}

/** One line on what happens next, without opening the release. */
export function nextStep(release: Release, nowSeconds: number): string {
  const apple = release.store === 'app_store'
  if (release.state === 'blocked') {
    return apple
      ? 'Fix it in App Store Connect'
      : 'Send it for review in Play Console'
  }
  if (release.state === 'rejected') return 'Fix and resubmit'
  if (release.state === 'approved') {
    return release.store_status === 'PENDING_DEVELOPER_RELEASE'
      ? 'Approved; release it when ready'
      : 'Approved; releasing soon'
  }
  if (storeError(release)) {
    return apple
      ? 'Fix the issue in App Store Connect'
      : 'Fix the issue in the store'
  }
  if (release.awaiting_approval) return 'Waiting for approval'
  switch (release.state) {
    case 'uploading':
      return 'Uploading to the store'
    case 'processing':
      return apple ? 'Apple is processing the build' : 'Store is processing'
    case 'in_review':
      if (!apple) return 'Waiting for store review'
      switch (release.store_status) {
        case 'IN_REVIEW':
        case 'IN_BETA_REVIEW':
          return 'Apple is reviewing it'
        case 'PENDING_DEVELOPER_RELEASE':
          return 'Release it in App Store Connect'
        case 'READY_FOR_REVIEW':
        case 'PREPARE_FOR_SUBMISSION':
          return 'Submit it for review in App Store Connect'
        default:
          return "In Apple's queue; review hasn't started"
      }
    case 'paused':
      return `Held at ${percent(release.rollout_fraction)} until resumed`
    case 'halted':
      return 'Stopped for new users until resumed'
    case 'complete':
      return 'Live for all users'
    case 'failed':
      return 'Release failed'
    case 'rolling': {
      if (!apple && release.auto_rollout === false) {
        return 'No schedule; raise it when ready'
      }
      if (
        release.next_fraction === null ||
        release.next_fraction === undefined
      ) {
        return 'Waiting to complete'
      }
      const target = percent(release.next_fraction)
      return release.next_step_at
        ? `${target} ${soon(release.next_step_at, nowSeconds)}`
        : `Next: ${target}`
    }
  }
}

/** One line for a list: how far it is and what comes next. */
export function standing(release: Release, nowSeconds: number): string {
  const share = percent(release.rollout_fraction)
  switch (release.state) {
    case 'rolling':
      return `${share} · ${nextStep(release, nowSeconds)}`
    case 'halted': {
      const crashes = crashLine(release)
      return crashes
        ? `Halted at ${share} · Crash rate ${crashes}`
        : `Halted at ${share}`
    }
    case 'paused':
      return `Paused at ${share}`
    case 'blocked':
    case 'rejected':
      return `${STATE[release.state]} · ${nextStep(release, nowSeconds)}`
    default:
      return nextStep(release, nowSeconds)
  }
}

/** The newest release on each track of each store, and the ones before. */
export function byTrack(releases: ReadonlyArray<Release>): {
  appStore: Array<Release>
  play: Array<Release>
  earlier: Array<Release>
} {
  const newestFirst = releases.toSorted(
    (one, other) => other.created_at - one.created_at,
  )
  const seen = new Set<string>()
  const current: Array<Release> = []
  const earlier: Array<Release> = []
  for (const release of newestFirst) {
    const track = `${release.store}:${release.track}`
    if (seen.has(track)) {
      earlier.push(release)
    } else {
      seen.add(track)
      current.push(release)
    }
  }
  return {
    appStore: current.filter((release) => release.store === 'app_store'),
    play: current.filter((release) => release.store === 'google_play'),
    earlier,
  }
}

/** The steps still ahead, in a line: "50%, 100% every 24h". */
export function schedule(release: Release): string | undefined {
  if (release.auto_rollout === false) return undefined
  const ahead = (release.policy.steps ?? []).filter(
    (step) => step > release.rollout_fraction,
  )
  if (ahead.length === 0) return undefined
  const shares = ahead.map(percent).join(', ')
  const hours = release.policy.interval_hours
  return hours ? `${shares} every ${hours}h` : shares
}

/** The store's own words on why a release is stuck, a line each. */
export function storeSaid(release: Release): Array<string> {
  const said =
    storeError(release) ??
    (release.state === 'complete' ? undefined : release.state_reason)
  return said ? said.split('\n').filter((line) => line.trim()) : []
}

/** Crash rate beside the rate that halts the rollout: "0.4%, limit 2%". */
export function crashLine(release: Release): string | undefined {
  if (release.crash_rate === null || release.crash_rate === undefined) {
    return undefined
  }
  const rate = percent(release.crash_rate)
  return release.crash_rate_threshold
    ? `${rate}, limit ${percent(release.crash_rate_threshold)}`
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

const store = (release: Release) =>
  release.store === 'app_store' ? 'App Store Connect' : 'Play Console'

export const ACTIONS = {
  approve: {
    verb: 'Approve',
    done: 'Release approved',
    ask: {
      title: 'Approve release?',
      consequence: (release) =>
        `${versionLabel(release)} continues to ${destination(release).replace(' · ', ' ')}.`,
    },
  },
  raise: { verb: 'Update rollout', done: 'Rollout updated' },
  resume: {
    verb: 'Resume',
    done: 'Rollout resumed',
    ask: {
      title: 'Resume rollout?',
      consequence: (release) =>
        `${versionLabel(release)} continues its schedule from ${percent(release.rollout_fraction)}.`,
    },
  },
  pause: {
    verb: 'Pause',
    done: 'Rollout paused',
    ask: {
      title: 'Pause rollout?',
      consequence: (release) =>
        `${versionLabel(release)} stays at ${percent(release.rollout_fraction)} until resumed.`,
    },
  },
  complete: {
    verb: 'Release to everyone',
    done: 'Released to everyone',
    ask: {
      title: 'Release to everyone?',
      consequence: (release) =>
        `${versionLabel(release)} goes to 100% of ${release.track} users.`,
    },
  },
  halt: {
    verb: 'Halt rollout',
    done: 'Rollout halted',
    ask: {
      title: 'Halt rollout?',
      consequence: (release) =>
        `New users stop getting ${versionLabel(release)}; people who updated keep it.`,
    },
  },
  retry: {
    verb: 'Check again now',
    done: 'Checking the store again',
  },
  release_now: {
    verb: 'Release now',
    done: 'Release requested',
    ask: {
      title: 'Release on the App Store now?',
      consequence: (release) =>
        `${versionLabel(release)} goes live once Apple processes the request.`,
    },
  },
  resubmit: {
    verb: 'Resubmit for review',
    done: 'Resubmitted for review',
    ask: {
      title: 'Resubmit for review?',
      consequence: (release) =>
        `${versionLabel(release)} goes back to App Review with the same build.`,
    },
  },
  pull_from_review: {
    verb: 'Pull from review',
    done: 'Pulled from review',
    ask: {
      title: 'Pull from review?',
      consequence: (release) =>
        `${versionLabel(release)} leaves App Review and waits to be submitted again.`,
    },
  },
  mark_sent_for_review: {
    verb: 'Mark sent for review',
    done: 'Marked as sent for review',
    ask: {
      title: 'Did you send it for review?',
      consequence: (release) =>
        `Oore follows ${versionLabel(release)} once it is sent in ${store(release)}.`,
    },
  },
  mark_rejected: {
    verb: 'Mark rejected',
    done: 'Marked as rejected',
    ask: {
      title: 'Did Google reject it?',
      consequence: (release) =>
        `Records that Google Play rejected ${versionLabel(release)}.`,
    },
  },
  attach_schedule: {
    verb: 'Manage rollout with Oore',
    done: 'Oore manages this rollout now',
    ask: {
      title: 'Manage this rollout with Oore?',
      consequence: (release) =>
        `Oore raises ${versionLabel(release)} on its schedule and halts it on crash spikes.`,
    },
  },
  detach_schedule: {
    verb: 'Stop scheduled steps',
    done: 'Schedule detached',
    ask: {
      title: 'Stop scheduled steps?',
      consequence: (release) =>
        `${versionLabel(release)} stays at ${percent(release.rollout_fraction)} until someone raises it.`,
    },
  },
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
export function offered(release: Release): {
  lead: ReleaseAction | undefined
  rest: Array<ReleaseAction>
} {
  const allowed = ORDER.filter((action) =>
    release.allowed_actions.includes(action),
  )
  const lead = allowed.find((action) => !STOPS.has(action))
  return { lead, rest: allowed.filter((action) => action !== lead) }
}

/** Why a typed rollout share cannot be sent, or nothing when it can. */
export function rolloutError(
  share: number,
  currentFraction: number,
): string | undefined {
  const current = Math.round(currentFraction * 10_000) / 100
  if (!Number.isFinite(share)) return 'Enter a number'
  if (share <= current) return `Enter more than the current ${current}%`
  if (share > 100) return 'Enter 100% or less'
  return undefined
}

/** What one history entry changed: "5% to 20%", "Rolling out". */
export function historyTitle(entry: ReleaseHistoryEntry): string {
  const [from, to] = [entry.from_fraction, entry.to_fraction]
  if (
    from !== null &&
    from !== undefined &&
    to !== null &&
    to !== undefined &&
    from !== to
  ) {
    return `${percent(from)} to ${percent(to)}`
  }
  return entry.from_state ? STATE[entry.to_state] : 'Created'
}
