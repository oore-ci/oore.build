import type {
  EnvironmentPromotion,
  ProjectEnvironment,
} from '@oore/client/models'
import { BUILD_IDS, PROJECT_IDS, USER_IDS, ago } from '../seed'
import { ENVIRONMENT_IDS } from './environment-ids'
import { RELEASE_IDS } from './releases'

export { ENVIRONMENT_IDS }

/** Stored environments; the handlers add latest_release. */
export type DemoEnvironment = Omit<ProjectEnvironment, 'latest_release'>

/** Stored promotions; the handlers add names, emails and can_decide. */
export interface DemoPromotion extends Omit<
  EnvironmentPromotion,
  | 'can_decide'
  | 'environment_name'
  | 'source_environment_name'
  | 'requested_by_email'
  | 'decided_by_email'
> {
  requested_by?: string
  decided_by?: string
}

const D = 86400
const E = ENVIRONMENT_IDS
const ADMIN = [{ user_id: USER_IDS.admin, email: 'demo+admin@oore.build' }]
const FULL = { steps: [1], interval_hours: 24, approval: 'none' as const }

const ENV_EXTRA = new Map<string, Partial<DemoEnvironment>>([
  [E.shopQa, { approval_required: true, approvers: { users: ADMIN } }],
  [
    E.shopBeta,
    {
      approval_required: true,
      approvers: { users: ADMIN },
      rollout_policy: {
        steps: [0.5, 1],
        interval_hours: 12,
        crash_rate_threshold: 0.02,
        approval: 'none',
      },
    },
  ],
  [
    E.shopProduction,
    {
      approval_required: true,
      rollout_policy: {
        steps: [0.01, 0.05, 0.2, 0.5, 1],
        interval_hours: 24,
        crash_rate_threshold: 0.02,
        approval: 'none',
      },
    },
  ],
  [
    E.shopAppStore,
    {
      approval_required: true,
      rollout_policy: {
        steps: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1],
        interval_hours: 24,
        approval: 'none',
      },
      submit_for_review: true,
    },
  ],
])

export const demoEnvironments: Array<DemoEnvironment> = `
${E.shopInternal}|internal|Internal|google_play|internal|30
${E.shopQa}|qa|QA|google_play|closed|21
${E.shopBeta}|beta|Beta|google_play|open|30
${E.shopProduction}|production|Production|google_play|production|30
${E.shopTestflight}|testflight|TestFlight|app_store|Internal|20
${E.shopAppStore}|app-store|App Store|app_store|app_store|20
`
  .trim()
  .split('\n')
  .map((line, position) => {
    const [id, key, name, rawStore, track, days] = line.split('|')
    const ts = ago(D * Number(days))
    return {
      id,
      project_id: PROJECT_IDS.flutterShop,
      key,
      name,
      position,
      store: rawStore === 'app_store' ? 'app_store' : 'google_play',
      track,
      approval_required: false,
      approvers: { users: [] },
      rollout_policy: FULL,
      promotable: true,
      created_at: ts,
      updated_at: ts,
      ...ENV_EXTRA.get(id),
    }
  })

const P_STATES = new Map<string, DemoPromotion['state']>([
  ['pending', 'pending'],
  ['completed', 'completed'],
])

export const demoPromotions: Array<DemoPromotion> = `
promo-demo-003|${BUILD_IDS.succeeded7}|145|2.5.0|${E.shopQa}|${RELEASE_IDS.shopInternalNext}|internal||pending|1800|1800|${USER_IDS.developer}|||Order tracking passed internal QA
promo-demo-002|${BUILD_IDS.succeeded1}|141|2.4.0|${E.shopProduction}|${RELEASE_IDS.shopBeta}|open|${RELEASE_IDS.shopProduction}|completed|${D * 2 + 7200}|${D * 2 + 3600}|${USER_IDS.developer}|${USER_IDS.owner}|${D * 2 + 3600}|Beta crash rate stayed under 0.3%
promo-demo-001|${BUILD_IDS.succeeded1}|141|2.4.0|${E.shopBeta}|${RELEASE_IDS.shopInternal}|internal|${RELEASE_IDS.shopBeta}|completed|${D * 4 + 600}|${D * 4}|${USER_IDS.owner}|${USER_IDS.owner}|${D * 4}|
`
  .trim()
  .split('\n')
  .map((line) => {
    const [
      id,
      build_id,
      num,
      version_name,
      environment_id,
      source_release_id,
      source_track,
      release_id,
      state,
      created,
      updated,
      requested_by,
      decided_by,
      decided_at,
      reason,
    ] = line.split('|')
    const item: DemoPromotion = {
      id,
      project_id: PROJECT_IDS.flutterShop,
      build_id,
      build_number: Number(num),
      version_name,
      version_code: Number(num),
      environment_id,
      source_release_id,
      source_track,
      state: P_STATES.get(state) ?? 'pending',
      created_at: ago(Number(created)),
      updated_at: ago(Number(updated)),
    }
    if (release_id) item.release_id = release_id
    if (reason) item.reason = reason
    if (requested_by) item.requested_by = requested_by
    if (decided_by) item.decided_by = decided_by
    if (decided_at) item.decided_at = ago(Number(decided_at))
    return item
  })
