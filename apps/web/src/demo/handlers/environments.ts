import { HttpResponse } from 'msw'
import * as z from 'zod'
import type { CreatePromotionRequest } from '@oore/client/models'
import { approversSummary, playTrackStagesRollouts } from '../rules'
import { ago } from '../seed'
import type { DemoEnvironment, DemoPromotion } from '../data/environments'
import type { DemoRelease } from '../data/releases'
import type { DemoPersona } from '../personas'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { demoState } from '../state'
import { demoApi } from './api'
import { demoDelay, demoError, demoNotFound, parseBody } from './helpers'
import { withReleaseContext } from './releases'

const promoteSchema = z.toZod<CreatePromotionRequest>()(
  z.object({
    build_id: z.string(),
    environment_id: z.string(),
    reason: z.string().nullish(),
  }),
)

const decisionSchema = z.object({ reason: z.string().nullish() })

function emailOf(userId: string | undefined) {
  return userId
    ? demoState.users.find((user) => user.id === userId)?.email
    : undefined
}

function environmentName(environmentId: string | null | undefined) {
  return demoState.environments.find((item) => item.id === environmentId)?.name
}

/** Mirrors the daemon: named approvers and an approver role, else maintainers. */
function canApprove(
  persona: DemoPersona,
  environment: DemoEnvironment | undefined,
) {
  if (persona.role === 'owner' || persona.role === 'admin') return true
  if (!environment) return false
  const role = getDemoProjectRole(persona, environment.project_id)
  if (!role || role === 'viewer') return false
  const approvers = environment.approvers
  const users = approvers?.users ?? []
  if (!approvers?.role && users.length === 0) return role === 'maintainer'
  if (approvers?.role === 'developer') return true
  if (approvers?.role === 'maintainer' && role === 'maintainer') return true
  return users.some((user) => user.user_id === persona.userId)
}

function withPromotionContext(promotion: DemoPromotion, persona: DemoPersona) {
  const environment = demoState.environments.find(
    (item) => item.id === promotion.environment_id,
  )
  const source = demoState.releases.find(
    (release) => release.id === promotion.source_release_id,
  )
  return {
    ...promotion,
    environment_name: environmentName(promotion.environment_id) ?? 'Deleted',
    source_environment_name: environmentName(source?.environment_id),
    requested_by_email: emailOf(promotion.requested_by),
    decided_by_email: emailOf(promotion.decided_by),
    can_decide:
      promotion.state === 'pending' && canApprove(persona, environment),
  }
}

function withEnvironmentContext(
  environment: DemoEnvironment,
  persona: DemoPersona,
) {
  const latest = demoState.releases
    .filter((release) => release.environment_id === environment.id)
    .sort((left, right) => right.created_at - left.created_at)[0]
  return {
    ...environment,
    latest_release: latest ? withReleaseContext(latest, persona) : undefined,
  }
}

function promote(
  promotion: DemoPromotion,
  environment: DemoEnvironment,
  persona: DemoPersona,
) {
  const source = demoState.releases.find(
    (release) => release.id === promotion.source_release_id,
  )
  if (!source) return
  const steps = environment.rollout_policy.steps ?? [1]
  const appStore = environment.store === 'app_store'
  // An App Store version waits for App Review; TestFlight testers have it at once.
  const inReview = appStore && environment.track === 'app_store'
  const first =
    appStore || !playTrackStagesRollouts(environment.track)
      ? 1
      : (steps.at(0) ?? 1)
  const release: DemoRelease = {
    ...source,
    id: `rel-demo-promoted-${Date.now()}`,
    track: environment.track,
    state: inReview ? 'in_review' : first >= 1 ? 'complete' : 'rolling',
    rollout_fraction: inReview ? 0 : first,
    next_fraction:
      first >= 1 ? null : (steps.find((step) => step > first) ?? null),
    next_step_at:
      first >= 1
        ? null
        : ago(-3600 * (environment.rollout_policy.interval_hours ?? 24)),
    policy: environment.rollout_policy,
    crash_rate_threshold: environment.rollout_policy.crash_rate_threshold,
    environment_id: environment.id,
    environment_name: environment.name,
    promoted_from_release_id: source.id,
    awaiting_approval: false,
    created_at: ago(0),
    updated_at: ago(0),
  }
  demoState.releases.unshift(release)
  demoState.releaseHistory[release.id] = [
    {
      id: `relh-demo-${Date.now()}`,
      at: ago(0),
      actor_id: persona.userId,
      actor_email: persona.email,
      to_state: release.state,
      to_fraction: release.rollout_fraction,
      reason: `Promoted from ${source.environment_name ?? `the ${source.track} track`} without a new build${
        inReview
          ? environment.submit_for_review
            ? `. Submitted version ${source.version_name ?? ''} for App Store review`
            : `. Build attached to version ${source.version_name ?? ''}; submit it for review in App Store Connect`
          : appStore
            ? `. Available in TestFlight to ${environment.track}`
            : ''
      }`,
    },
  ]
  promotion.state = 'completed'
  promotion.release_id = release.id
  promotion.updated_at = ago(0)
}

export const environmentHandlers = [
  demoApi.listProjectEnvironments(async ({ params, request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    const projectId = String(params.project_id)
    if (!getDemoProjectRole(persona, projectId)) return demoNotFound('Project')
    const environments = demoState.environments
      .filter((environment) => environment.project_id === projectId)
      .sort((left, right) => left.position - right.position)
      .map((environment) => withEnvironmentContext(environment, persona))
    const promotions = demoState.promotions
      .filter((promotion) => promotion.project_id === projectId)
      .sort((left, right) => right.created_at - left.created_at)
      .slice(0, 25)
      .map((promotion) => withPromotionContext(promotion, persona))
    return HttpResponse.json({ environments, promotions })
  }),

  demoApi.promoteBuild(async ({ params, request }) => {
    await demoDelay(400)
    const persona = getDemoPersonaFromRequest(request)
    const projectId = String(params.project_id)
    const role = getDemoProjectRole(persona, projectId)
    if (!role) return demoNotFound('Project')
    const body = await parseBody(request, promoteSchema)
    const environment = demoState.environments.find(
      (item) =>
        item.id === body.environment_id && item.project_id === projectId,
    )
    if (!environment) return demoNotFound('Environment')
    const allowed = environment.approval_required
      ? role !== 'viewer'
      : role === 'maintainer'
    if (!allowed) {
      return demoError('Maintainer role required', 'permission_denied', 403)
    }
    if (
      demoState.releases.some(
        (release) =>
          release.build_id === body.build_id &&
          release.environment_id === environment.id &&
          release.state !== 'failed',
      )
    ) {
      return demoError(
        `This build already has a release in ${environment.name}`,
        'already_in_environment',
        409,
      )
    }
    if (
      demoState.promotions.some(
        (promotion) =>
          promotion.build_id === body.build_id &&
          promotion.environment_id === environment.id &&
          promotion.state === 'pending',
      )
    ) {
      return demoError('Already waiting for approval', 'promotion_pending', 409)
    }
    const source = demoState.releases
      .filter(
        (release) =>
          release.build_id === body.build_id &&
          release.store === environment.store &&
          !(release.store === 'app_store' && release.track === 'app_store') &&
          ['rolling', 'paused', 'complete'].includes(release.state) &&
          release.environment_id !== environment.id,
      )
      .sort((left, right) => right.created_at - left.created_at)[0]
    if (!source) {
      return demoError(
        environment.store === 'app_store'
          ? 'This build has no TestFlight release to promote.'
          : 'This build has no live Google Play release to promote.',
        'no_source_release',
        409,
      )
    }
    const promotion: DemoPromotion = {
      id: `promo-demo-${Date.now()}`,
      project_id: projectId,
      build_id: body.build_id,
      build_number: source.build_number,
      version_name: source.version_name,
      version_code: source.version_code,
      environment_id: environment.id,
      source_release_id: source.id,
      source_track: source.track,
      state: environment.approval_required ? 'pending' : 'promoting',
      reason: body.reason,
      requested_by: persona.userId,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.promotions.unshift(promotion)
    if (!environment.approval_required) promote(promotion, environment, persona)
    return HttpResponse.json(withPromotionContext(promotion, persona))
  }),

  ...(['approvePromotion', 'rejectPromotion'] as const).map((operation) =>
    demoApi[operation](async ({ params, request }) => {
      await demoDelay(400)
      const persona = getDemoPersonaFromRequest(request)
      const promotion = demoState.promotions.find(
        (item) =>
          item.id === params.promotion_id &&
          item.project_id === params.project_id,
      )
      if (!promotion || !getDemoProjectRole(persona, promotion.project_id)) {
        return demoNotFound('Promotion')
      }
      const target = demoState.environments.find(
        (item) => item.id === promotion.environment_id,
      )
      if (!canApprove(persona, target)) {
        return demoError(
          `Only these people can approve or reject promotions into ${target?.name ?? 'this environment'}: ${approversSummary(target?.approvers)}`,
          'permission_denied',
          403,
        )
      }
      if (promotion.state !== 'pending') {
        return demoError(
          'Not waiting for approval',
          'promotion_not_pending',
          409,
        )
      }
      const body = decisionSchema.parse(await request.json().catch(() => ({})))
      promotion.decided_by = persona.userId
      promotion.decided_at = ago(0)
      promotion.decision_reason = body.reason
      const environment = demoState.environments.find(
        (item) => item.id === promotion.environment_id,
      )
      if (operation === 'rejectPromotion' || !environment) {
        promotion.state = 'rejected'
        promotion.updated_at = ago(0)
      } else {
        promote(promotion, environment, persona)
      }
      return HttpResponse.json(withPromotionContext(promotion, persona))
    }),
  ),
]
