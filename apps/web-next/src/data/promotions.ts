// Moving a release along an app's tracks, and holding every release back:
// where a release can go next, how a promotion stands, and what a freeze
// says.
import type {
  EnvironmentPromotion,
  ProjectEnvironment,
  PromotionState,
  Release,
  ReleaseFreeze,
} from '@oore/client/models'
import { refusal, refusalCode } from './refusal'
import { ago } from './time'

type Track = Pick<
  ProjectEnvironment,
  | 'approval_required'
  | 'id'
  | 'latest_release'
  | 'name'
  | 'promotable'
  | 'store'
>

const OUT = new Set(['rolling', 'paused', 'complete'])

/**
 * The track a release can be promoted from: its own, while it is the
 * newest release there and people can get it. A release on the App Store
 * itself is the end of the path, and one found in the store has no build
 * to promote.
 */
export function promotionSource<Env extends Track>(
  environments: ReadonlyArray<Env>,
  release: Pick<Release, 'build_id' | 'environment_id' | 'id'>,
): Env | undefined {
  if (!release.environment_id || !release.build_id) return undefined
  const environment = environments.find(
    (candidate) => candidate.id === release.environment_id,
  )
  const latest = environment?.latest_release
  if (!latest || latest.id !== release.id) return undefined
  if (latest.store === 'app_store' && latest.track === 'app_store') {
    return undefined
  }
  return OUT.has(latest.state) ? environment : undefined
}

/**
 * Where a release may go from `source`, the usual next track first. People
 * who do not manage the app can only ask, so they get the tracks where
 * someone approves.
 */
export function promotionTargets<Env extends Track>(
  environments: ReadonlyArray<Env>,
  source: Env,
  manages: boolean,
): Array<Env> {
  const from = environments.findIndex((item) => item.id === source.id)
  const open = (item: Env) =>
    item.id !== source.id &&
    item.promotable &&
    item.store === source.store &&
    (manages || item.approval_required)
  const later = environments.slice(from + 1).filter(open)
  // Only a step forward is offered by name; going back is a choice made
  // in the sheet.
  return later.length > 0
    ? [...later, ...environments.slice(0, from).filter(open)]
    : []
}

const REFUSED = new Map([
  ['already_in_environment', 'This build already has a release there'],
  ['promotion_pending', 'This promotion already waits for approval'],
])

export function promotionRefusal(cause: unknown): string {
  return (
    REFUSED.get(refusalCode(cause) ?? '') ??
    refusal(cause, 'Could not promote the release')
  )
}

const STANDS = {
  pending: 'waits for approval',
  promoting: 'is on its way',
  completed: 'done',
  rejected: 'was rejected',
  failed: 'failed',
} satisfies Record<PromotionState, string>

const DRAWN = {
  pending: 'need',
  promoting: 'run',
  completed: 'ok',
  rejected: 'skip',
  failed: 'bad',
} as const satisfies Record<PromotionState, string>

export interface PromotionRow {
  id: string
  state: (typeof DRAWN)[PromotionState]
  title: string
  /** Who asked, why, and what the store or the approver answered. */
  meta: string
  /** Where the promoted release is, once there is one. */
  releaseId: string | undefined
  decides: boolean
  /** Still waiting for an approver or the store. */
  open: boolean
  at: number
}

const SHOWN = 3

/** The promotions of one release, the ones still open first. */
export function promotionsOf(
  promotions: ReadonlyArray<EnvironmentPromotion>,
  releaseId: string,
): Array<PromotionRow> {
  const open = (promotion: EnvironmentPromotion) =>
    promotion.state === 'pending' || promotion.state === 'promoting'
  return promotions
    .filter((promotion) => promotion.source_release_id === releaseId)
    .sort(
      (a, b) =>
        Number(open(b)) - Number(open(a)) || b.created_at - a.created_at,
    )
    .slice(0, SHOWN)
    .map((promotion) => ({
      id: promotion.id,
      state: DRAWN[promotion.state],
      title:
        promotion.state === 'completed'
          ? `Promoted to ${promotion.environment_name}`
          : `Promotion to ${promotion.environment_name} ${STANDS[promotion.state]}`,
      meta: [
        promotion.requested_by_email,
        promotion.reason,
        promotion.error ?? promotion.decision_reason,
      ]
        .filter(Boolean)
        .join(' · '),
      releaseId: promotion.release_id ?? undefined,
      decides: promotion.state === 'pending' && promotion.can_decide,
      open: open(promotion),
      at: promotion.decided_at ?? promotion.created_at,
    }))
}

/** The freeze that holds an app: its own, else the one on every app. */
export function activeFreeze(
  freezes: ReadonlyArray<ReleaseFreeze>,
  projectId: string,
): ReleaseFreeze | undefined {
  return (
    freezes.find((freeze) => freeze.project_id === projectId) ??
    freezes.find((freeze) => !freeze.project_id)
  )
}

export interface FreezeLine {
  text: string
  meta: string
}

/** "Releases are frozen: sale weekend", who froze them and when. */
export function freezeLine(
  freeze: Pick<
    ReleaseFreeze,
    'created_at' | 'created_by_email' | 'project_id' | 'reason'
  >,
  nowSeconds: number,
): FreezeLine {
  const what = freeze.project_id ? 'Releases are' : 'Every app’s releases are'
  return {
    text: `${what} frozen: ${freeze.reason}`,
    meta: [freeze.created_by_email, ago(nowSeconds - freeze.created_at)]
      .filter(Boolean)
      .join(' · '),
  }
}

/**
 * Who may lift a freeze: the app's maintainers lift the app's own, and
 * only owners and admins lift one that holds every app.
 */
export function mayLift(
  freeze: Pick<ReleaseFreeze, 'project_id'>,
  who: { manages: boolean; everyApp: boolean },
): boolean {
  return freeze.project_id ? who.manages : who.everyApp
}
