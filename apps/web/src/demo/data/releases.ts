import { BUILD_IDS, PROJECT_IDS, USER_IDS, ago } from '../seed'
import { ENVIRONMENT_IDS } from './environment-ids'
import type { Release, ReleaseHistoryEntry } from '@oore/client/models'

export const RELEASE_IDS = {
  shopProduction: 'rel-demo-001',
  shopPrevious: 'rel-demo-002',
  adminInternal: 'rel-demo-003',
  shopInternal: 'rel-demo-004',
  shopBeta: 'rel-demo-005',
  shopInternalNext: 'rel-demo-006',
  shopTestflight: 'rel-demo-007',
  shopAppStore: 'rel-demo-008',
  adminProduction: 'rel-demo-009',
  paymentsAppStore: 'rel-demo-010',
  paymentsTestflight: 'rel-demo-011',
  adminClosed: 'rel-demo-012',
} as const

const DEFAULT_POLICY = {
  steps: [0.01, 0.05, 0.2, 0.5, 1],
  interval_hours: 24,
  crash_rate_threshold: 0.02,
  approval: 'none' as const,
}

const FULL_POLICY = { ...DEFAULT_POLICY, steps: [1] }

/** Stored releases; the handlers add project_name and allowed_actions. */
export type DemoRelease = Omit<Release, 'allowed_actions' | 'project_name'>

type ReleaseSeed = Pick<
  DemoRelease,
  | 'id'
  | 'project_id'
  | 'store'
  | 'track'
  | 'package_name'
  | 'version_name'
  | 'version_code'
  | 'state'
  | 'created_at'
  | 'updated_at'
> &
  Partial<DemoRelease>

function demoRelease(seed: ReleaseSeed): DemoRelease {
  return {
    build_id: null,
    build_number: null,
    artifact_id: null,
    platform: seed.store === 'app_store' ? 'ios' : 'android',
    auto_rollout: true,
    rollout_fraction: seed.state === 'complete' ? 1 : 0,
    next_fraction: null,
    next_step_at: null,
    health: 'unknown',
    crash_rate: null,
    crash_rate_threshold: null,
    policy: DEFAULT_POLICY,
    awaiting_approval: false,
    ...seed,
  }
}

function historyEntry(
  id: string,
  atAgo: number,
  to_state: ReleaseHistoryEntry['to_state'],
  extra?: Partial<Omit<ReleaseHistoryEntry, 'id' | 'at' | 'to_state'>>,
): ReleaseHistoryEntry {
  return { id, at: ago(atAgo), to_state, ...extra }
}

const OWNER_ACTOR = {
  actor_id: USER_IDS.owner,
  actor_email: 'demo+owner@oore.build',
}

export const demoReleases: Array<DemoRelease> = [
  // The case that started v0.1.51: Apple refused the submission before
  // review, so the release says blocked instead of "in review".
  demoRelease({
    id: RELEASE_IDS.shopAppStore,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded8,
    build_number: 146,
    store: 'app_store',
    track: 'app_store',
    package_name: 'build.oore.demo.shop',
    version_name: '2.5.1',
    version_code: 146,
    state: 'blocked',
    state_reason:
      "App Store Connect refused the request: Adding version to review submission failed (409 Conflict): STATE_ERROR.ENTITY_STATE_INVALID: This resource cannot be reviewed, please check associated errors to see why.\n- An age rating declaration update is required before this version can be submitted.\n- You must provide a value for the attribute 'whatsNew' with this request.",
    store_status: 'PREPARE_FOR_SUBMISSION',
    console_url:
      'https://appstoreconnect.apple.com/apps/6450000001/distribution/ios/version/inflight',
    origin: 'oore',
    created_at: ago(250),
    updated_at: ago(250),
    store_error:
      "Adding version to review submission failed (409 Conflict): STATE_ERROR.ENTITY_STATE_INVALID: This resource cannot be reviewed, please check associated errors to see why.\n- An age rating declaration update is required before this version can be submitted.\n- You must provide a value for the attribute 'whatsNew' with this request.",
    store_error_since: ago(200),
  }),
  demoRelease({
    id: RELEASE_IDS.shopTestflight,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded7,
    build_number: 145,
    store: 'app_store',
    track: 'Internal',
    package_name: 'build.oore.demo.shop',
    version_name: '2.5.0',
    version_code: 145,
    state: 'complete',
    policy: FULL_POLICY,
    environment_id: ENVIRONMENT_IDS.shopTestflight,
    environment_name: 'TestFlight',
    created_at: ago(4300),
    updated_at: ago(3900),
  }),
  demoRelease({
    id: RELEASE_IDS.shopProduction,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded1,
    build_number: 141,
    store: 'google_play',
    track: 'production',
    package_name: 'build.oore.demo.shop',
    version_name: '2.4.0',
    version_code: 141,
    state: 'rolling',
    rollout_fraction: 0.2,
    next_fraction: 0.5,
    next_step_at: ago(-3600 * 9),
    health: 'healthy',
    crash_rate: 0.004,
    crash_rate_threshold: 0.02,
    environment_id: ENVIRONMENT_IDS.shopProduction,
    environment_name: 'Production',
    promoted_from_release_id: RELEASE_IDS.shopBeta,
    created_at: ago(86400 * 2 + 3600),
    updated_at: ago(3600 * 15),
  }),
  demoRelease({
    id: RELEASE_IDS.shopInternalNext,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded7,
    build_number: 145,
    store: 'google_play',
    track: 'internal',
    package_name: 'build.oore.demo.shop',
    version_name: '2.5.0',
    version_code: 145,
    state: 'complete',
    policy: FULL_POLICY,
    environment_id: ENVIRONMENT_IDS.shopInternal,
    environment_name: 'Internal',
    created_at: ago(4700),
    updated_at: ago(4700),
  }),
  // Halted on a crash spike from one device after Production got 2.4.0;
  // the Releases tab offers Resume once the cause is known.
  demoRelease({
    id: RELEASE_IDS.shopBeta,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded1,
    build_number: 141,
    store: 'google_play',
    track: 'open',
    package_name: 'build.oore.demo.shop',
    version_name: '2.4.0',
    version_code: 141,
    state: 'halted',
    rollout_fraction: 0.5,
    next_fraction: 1,
    health: 'breached',
    crash_rate: 0.024,
    crash_rate_threshold: 0.02,
    policy: { ...DEFAULT_POLICY, steps: [0.5, 1], interval_hours: 12 },
    environment_id: ENVIRONMENT_IDS.shopBeta,
    environment_name: 'Beta',
    promoted_from_release_id: RELEASE_IDS.shopInternal,
    created_at: ago(86400 * 4),
    updated_at: ago(3600 * 6),
  }),
  demoRelease({
    id: RELEASE_IDS.shopInternal,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded1,
    build_number: 141,
    store: 'google_play',
    track: 'internal',
    package_name: 'build.oore.demo.shop',
    version_name: '2.4.0',
    version_code: 141,
    state: 'complete',
    policy: FULL_POLICY,
    environment_id: ENVIRONMENT_IDS.shopInternal,
    environment_name: 'Internal',
    created_at: ago(86400 * 5),
    updated_at: ago(86400 * 5),
  }),
  demoRelease({
    id: RELEASE_IDS.adminInternal,
    project_id: PROJECT_IDS.internalAdmin,
    build_id: BUILD_IDS.succeeded2,
    build_number: 89,
    store: 'google_play',
    track: 'internal',
    package_name: 'build.oore.demo.admin',
    version_name: '1.8.2',
    version_code: 89,
    state: 'paused',
    rollout_fraction: 1,
    policy: FULL_POLICY,
    created_at: ago(86400),
    updated_at: ago(3600 * 3),
  }),
  demoRelease({
    id: RELEASE_IDS.shopPrevious,
    project_id: PROJECT_IDS.flutterShop,
    build_id: BUILD_IDS.succeeded3,
    build_number: 140,
    store: 'google_play',
    track: 'production',
    package_name: 'build.oore.demo.shop',
    version_name: '2.3.1',
    version_code: 140,
    state: 'complete',
    health: 'healthy',
    crash_rate: 0.003,
    crash_rate_threshold: 0.02,
    created_at: ago(86400 * 9),
    updated_at: ago(86400 * 5),
  }),
  // Staged in Play Console by hand; Oore found it and follows it.
  demoRelease({
    id: RELEASE_IDS.adminProduction,
    project_id: PROJECT_IDS.internalAdmin,
    store: 'google_play',
    track: 'production',
    package_name: 'build.oore.demo.admin',
    version_name: '1.8.1',
    version_code: 88,
    state: 'rolling',
    origin: 'adopted',
    auto_rollout: false,
    console_url:
      'https://play.google.com/apps/publish/?package=build.oore.demo.admin',
    rollout_fraction: 0.1,
    health: 'healthy',
    crash_rate: 0.004,
    crash_rate_threshold: 0.02,
    created_at: ago(3600 * 20),
    updated_at: ago(3600 * 20),
  }),
  // Rejected in App Review: the reviewer's words and what to do next.
  demoRelease({
    id: RELEASE_IDS.paymentsAppStore,
    project_id: PROJECT_IDS.nativePayments,
    build_id: BUILD_IDS.succeeded6,
    build_number: 44,
    store: 'app_store',
    track: 'app_store',
    package_name: 'build.oore.demo.payments',
    version_name: '3.2.0',
    version_code: 44,
    state: 'rejected',
    state_reason:
      'Guideline 2.1 - Performance - App Completeness. We were unable to sign in with the demo account you provided: the app showed "Something went wrong" after tapping Continue. Please check the account works, or include a video of sign-in, and resubmit.',
    store_status: 'REJECTED',
    console_url:
      'https://appstoreconnect.apple.com/apps/6450000003/distribution/ios/version/inflight',
    created_at: ago(86400 * 2),
    updated_at: ago(3600 * 6),
  }),
  // A TestFlight build close to Apple's 90 day limit.
  demoRelease({
    id: RELEASE_IDS.paymentsTestflight,
    project_id: PROJECT_IDS.nativePayments,
    store: 'app_store',
    track: 'Beta',
    package_name: 'build.oore.demo.payments',
    version_name: '3.1.0',
    version_code: 39,
    state: 'complete',
    policy: FULL_POLICY,
    created_at: ago(86400 * 84),
    updated_at: ago(86400 * 84 - 3600),
  }),
  // In Google's review, which usually takes this app a few hours.
  demoRelease({
    id: RELEASE_IDS.adminClosed,
    project_id: PROJECT_IDS.internalAdmin,
    build_id: BUILD_IDS.succeeded2,
    build_number: 89,
    store: 'google_play',
    track: 'closed',
    package_name: 'build.oore.demo.admin',
    version_name: '1.9.0',
    version_code: 89,
    state: 'in_review',
    typical_review_seconds: 3600 * 5,
    created_at: ago(3600 * 2),
    updated_at: ago(3600 * 2),
  }),
]

export const demoReleaseHistory = {
  [RELEASE_IDS.adminProduction]: [
    historyEntry('relh-demo-011', 3600 * 20, 'rolling', {
      reason: 'Found rolling out in Play Console',
    }),
  ],
  [RELEASE_IDS.shopAppStore]: [
    historyEntry('relh-demo-010', 200, 'blocked', {
      from_state: 'processing',
      reason:
        "App Store Connect refused the request: Adding version to review submission failed (409 Conflict): STATE_ERROR.ENTITY_STATE_INVALID: This resource cannot be reviewed, please check associated errors to see why.\n- An age rating declaration update is required before this version can be submitted.\n- You must provide a value for the attribute 'whatsNew' with this request.",
    }),
    historyEntry('relh-demo-009', 250, 'processing', {
      reason:
        'Uploaded to App Store Connect; waiting for Apple to process the build',
    }),
  ],
  [RELEASE_IDS.shopProduction]: [
    historyEntry('relh-demo-004', 3600 * 15, 'rolling', {
      from_state: 'rolling',
      from_fraction: 0.05,
      to_fraction: 0.2,
    }),
    historyEntry('relh-demo-003', 86400 + 3600 * 15, 'rolling', {
      from_state: 'rolling',
      from_fraction: 0.01,
      to_fraction: 0.05,
    }),
    historyEntry('relh-demo-002', 86400 * 2, 'rolling', {
      from_state: 'in_review',
      from_fraction: 0,
      to_fraction: 0.01,
    }),
    historyEntry('relh-demo-001', 86400 * 2 + 3600, 'uploading', {
      ...OWNER_ACTOR,
      reason: 'Spring checkout release',
    }),
  ],
  [RELEASE_IDS.adminInternal]: [
    historyEntry('relh-demo-006', 3600 * 3, 'paused', {
      ...OWNER_ACTOR,
      from_state: 'rolling',
      reason: 'Waiting on QA sign-off',
    }),
    historyEntry('relh-demo-005', 86400, 'uploading', OWNER_ACTOR),
  ],
  [RELEASE_IDS.shopPrevious]: [
    historyEntry('relh-demo-008', 86400 * 5, 'complete', {
      from_state: 'rolling',
      from_fraction: 0.5,
      to_fraction: 1,
    }),
    historyEntry('relh-demo-007', 86400 * 9, 'uploading', OWNER_ACTOR),
  ],
} satisfies Partial<Record<string, Array<ReleaseHistoryEntry>>>
