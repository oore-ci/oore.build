import { demoApi } from './api'
import * as z from 'zod'
import type { ProjectRole, ReleaseAction } from '@oore/client/models'
import { ago } from '../seed'
import type { DemoRelease } from '../data/releases'
import { demoStoreVitals } from '../data/store-vitals'
import type { DemoPersona } from '../personas'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  demoNotFound,
  json,
  paginate,
  type DemoCtx,
} from './helpers'
import { demoActiveFreeze, demoFrozenResponse } from './release-freezes'

const releaseActionBodySchema = z.looseObject({
  reason: z.string().nullish(),
  fraction: z.number().nullish(),
})

const ALL_RELEASE_ACTIONS: Array<ReleaseAction> = [
  'approve',
  'raise',
  'pause',
  'resume',
  'halt',
  'complete',
  'retry',
  'release_now',
  'resubmit',
  'pull_from_review',
  'mark_sent_for_review',
  'mark_rejected',
  'attach_schedule',
  'detach_schedule',
]
const ROLE_ACTIONS = {
  maintainer: new Set<ReleaseAction>(ALL_RELEASE_ACTIONS),
  developer: new Set<ReleaseAction>(['pause', 'halt', 'retry']),
  viewer: new Set<ReleaseAction>(),
} satisfies Record<ProjectRole, ReadonlySet<ReleaseAction>>

const FREEZE_BLOCKED = new Set<ReleaseAction>([
  'raise',
  'resume',
  'complete',
  'approve',
  'release_now',
  'resubmit',
])

function stateActions(r: DemoRelease): Array<ReleaseAction> {
  if (r.awaiting_approval) return ['approve']
  const apple = r.store === 'app_store'
  switch (r.state) {
    case 'rolling':
      return apple
        ? ['pause', 'complete']
        : [
            'raise',
            'pause',
            'halt',
            'complete',
            r.auto_rollout ? 'detach_schedule' : 'attach_schedule',
          ]
    case 'paused':
      return apple ? ['resume', 'complete'] : ['resume', 'halt', 'complete']
    case 'halted':
      return ['resume']
    case 'blocked':
      return apple ? ['retry'] : ['mark_sent_for_review', 'mark_rejected']
    case 'in_review':
      return apple ? ['retry', 'pull_from_review'] : []
    case 'approved':
      return ['release_now', 'retry', 'pull_from_review']
    case 'rejected':
      return ['resubmit']
    case 'uploading':
    case 'processing':
      return apple ? ['retry'] : []
    default:
      return []
  }
}

export function withReleaseContext(release: DemoRelease, persona: DemoPersona) {
  const role = getDemoProjectRole(persona, release.project_id)
  const allowed = role ? ROLE_ACTIONS[role] : new Set<ReleaseAction>()
  return {
    ...release,
    project_name:
      demoState.projects.find((p) => p.id === release.project_id)?.name ??
      'Unknown app',
    allowed_actions: stateActions(release).filter((a) => allowed.has(a)),
  }
}

const nextFraction = (r: DemoRelease): number | null =>
  (r.policy.steps ?? []).find((step) => step > r.rollout_fraction) ?? null

interface ActionOutcome {
  state: DemoRelease['state']
  fraction: number
}

function applyAction(
  r: DemoRelease,
  action: ReleaseAction,
  fraction: number | null | undefined,
): ActionOutcome {
  const f = r.rollout_fraction
  switch (action) {
    case 'raise': {
      const target = fraction ?? nextFraction(r) ?? 1
      return { state: target >= 1 ? 'complete' : 'rolling', fraction: target }
    }
    case 'pause':
      return { state: 'paused', fraction: f }
    case 'resume':
      return { state: 'rolling', fraction: f }
    case 'halt':
      return { state: 'halted', fraction: f }
    case 'complete':
    case 'release_now':
      return { state: 'complete', fraction: 1 }
    case 'resubmit':
      return { state: 'in_review', fraction: 0 }
    case 'pull_from_review':
      return { state: 'blocked', fraction: 0 }
    case 'mark_sent_for_review':
      return f >= 1
        ? { state: 'complete', fraction: 1 }
        : { state: 'rolling', fraction: f }
    case 'mark_rejected':
      return { state: 'rejected', fraction: f }
    default:
      return { state: r.state, fraction: f }
  }
}

const releaseActionHandler =
  (action: ReleaseAction) =>
  async ({ params, request }: DemoCtx) => {
    await demoDelay(250)
    const persona = getDemoPersonaFromRequest(request)
    const release = demoState.releases.find((c) => c.id === params.release_id)
    if (!release || !getDemoProjectRole(persona, release.project_id))
      return demoNotFound('Release')
    if (
      !withReleaseContext(release, persona).allowed_actions.includes(action)
    ) {
      return demoError(`Cannot ${action} this release`, 'forbidden', 403)
    }
    const freeze = demoActiveFreeze(release.project_id)
    if (freeze && FREEZE_BLOCKED.has(action)) return demoFrozenResponse(freeze)
    const body = releaseActionBodySchema.parse(
      await request.json().catch(() => ({})),
    )
    const next = applyAction(release, action, body.fraction)
    const now = ago(0)
    ;(demoState.releaseHistory[release.id] ??= []).unshift({
      id: `relh-demo-${Date.now()}`,
      at: now,
      actor_id: persona.userId,
      actor_email: persona.email,
      from_state: release.state,
      to_state: next.state,
      from_fraction: release.rollout_fraction,
      to_fraction: next.fraction,
      reason: body.reason,
    })
    if (action === 'approve') {
      release.awaiting_approval = false
      release.approved_at = now
      release.approved_by_email = persona.email
    }
    if (action === 'attach_schedule') release.auto_rollout = true
    if (action === 'detach_schedule') release.auto_rollout = false
    release.state = next.state
    release.rollout_fraction = next.fraction
    if (action === 'resubmit') release.store_status = 'WAITING_FOR_REVIEW'
    else if (action === 'pull_from_review')
      release.store_status = 'DEVELOPER_REJECTED'
    if (next.state !== 'blocked' && next.state !== 'rejected')
      release.state_reason = null
    release.next_fraction =
      next.state === 'rolling' && release.auto_rollout
        ? nextFraction(release)
        : null
    release.next_step_at =
      release.next_fraction == null
        ? null
        : ago(-3600 * (release.policy.interval_hours ?? 24))
    release.updated_at = now
    return json(withReleaseContext(release, persona))
  }

const ACTION_ROUTES = [
  ['approveRelease', 'approve'],
  ['raiseRelease', 'raise'],
  ['pauseRelease', 'pause'],
  ['resumeRelease', 'resume'],
  ['haltRelease', 'halt'],
  ['completeRelease', 'complete'],
  ['retryRelease', 'retry'],
  ['releaseNowRelease', 'release_now'],
  ['resubmitRelease', 'resubmit'],
  ['pullFromReviewRelease', 'pull_from_review'],
  ['markSentForReviewRelease', 'mark_sent_for_review'],
  ['markRejectedRelease', 'mark_rejected'],
  ['attachScheduleRelease', 'attach_schedule'],
  ['detachScheduleRelease', 'detach_schedule'],
] as const

export const releaseHandlers = [
  demoApi.getStoreVitals(async ({ request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    return json(
      demoStoreVitals(
        demoState.projects.filter((p) => getDemoProjectRole(persona, p.id)),
      ),
    )
  }),

  demoApi.listReleases(async ({ request }) => {
    await demoDelay(150)
    const sp = new URL(request.url).searchParams
    const persona = getDemoPersonaFromRequest(request)
    const projectId = sp.get('project_id')
    const buildId = sp.get('build_id')
    const origin = sp.get('origin')
    const states = sp.get('state')?.split(',').filter(Boolean)
    const releases = demoState.releases
      .filter(
        (r) =>
          getDemoProjectRole(persona, r.project_id) &&
          (!projectId || r.project_id === projectId) &&
          (!buildId || r.build_id === buildId) &&
          (!origin || r.origin === origin) &&
          (!states?.length || states.includes(r.state)),
      )
      .sort((a, b) => b.updated_at - a.updated_at)
    const page = paginate(releases, sp)
    return json({
      releases: page.items.map((r) => withReleaseContext(r, persona)),
      total: page.total,
    })
  }),

  demoApi.getRelease(async ({ params, request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    const release = demoState.releases.find((r) => r.id === params.release_id)
    if (!release || !getDemoProjectRole(persona, release.project_id))
      return demoNotFound('Release')
    return json({
      release: withReleaseContext(release, persona),
      history: demoState.releaseHistory[release.id] ?? [],
    })
  }),

  ...ACTION_ROUTES.map(([op, action]) =>
    demoApi[op](releaseActionHandler(action)),
  ),
]
