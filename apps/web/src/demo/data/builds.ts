import {
  BUILD_IDS,
  PIPELINE_IDS,
  PROJECT_IDS,
  RUNNER_IDS,
  USER_IDS,
  ago,
} from '../seed'
import type { Build, BuildEvent } from '@oore/client/models'

type StepResult = NonNullable<Build['step_results']>[number]
type StepStatus = StepResult['status']

const PIPE_PROJECT = new Map<string, string>([
  [PIPELINE_IDS.shopAndroid, PROJECT_IDS.flutterShop],
  [PIPELINE_IDS.shopIos, PROJECT_IDS.flutterShop],
  [PIPELINE_IDS.adminAndroid, PROJECT_IDS.internalAdmin],
  [PIPELINE_IDS.paymentsAll, PROJECT_IDS.nativePayments],
])

function step(
  name: string,
  start: number,
  end: number,
  status: StepStatus = 'succeeded',
  exitCode = status === 'succeeded' ? 0 : status === 'failed' ? 1 : undefined,
): StepResult {
  return {
    name,
    status,
    exit_code: exitCode,
    started_at: ago(start),
    finished_at: ago(end),
    duration_ms: (start - end) * 1000,
  }
}

const STEP_STATUSES = new Map<string, StepStatus>([
  ['succeeded', 'succeeded'],
  ['failed', 'failed'],
  ['timed_out', 'timed_out'],
])

function parseSteps(spec: string): Array<StepResult> {
  return spec.split(',').map((entry) => {
    const [name, range, rawStatus, rawExit] = entry.split(':')
    const [start, end] = range.split('-').map(Number)
    const status = (rawStatus && STEP_STATUSES.get(rawStatus)) || 'succeeded'
    return step(name, start, end, status, rawExit ? Number(rawExit) : undefined)
  })
}

const B = BUILD_IDS
const P = PIPELINE_IDS
const R = RUNNER_IDS
const SHOP_CL =
  'Faster checkout, clearer payment errors, and fixes for saved delivery addresses.'

const EXTRA = new Map<string, Partial<Build>>([
  [
    B.running1,
    {
      step_results: parseSteps(
        'checkout:180-176,vm-start:176-150,pre_build-1:150-120,pre_build-2:120-60',
      ),
    },
  ],
  [
    B.running2,
    {
      workflow: 'release',
      trigger_type: 'manual',
      trigger_token_id: 'token-demo-003',
      trigger_token_name: 'Local CLI',
      changelog: 'Adds receipt sharing and improves payment retry messaging.',
      step_results: parseSteps('flutter pub get:90-60'),
    },
  ],
  [
    B.queued1,
    { changelog: 'Adds wishlist sharing and smoother cart updates.' },
  ],
  [
    B.awaitingApproval1,
    {
      approval: { state: 'pending', requested_at: ago(240), can_decide: true },
    },
  ],
  [
    B.rehearsalFailed,
    {
      workflow: 'release',
      trigger_type: 'manual',
      version_name: '3.3.0',
      version_code: 48,
      commit_title: 'Receipt sharing',
      commit_author: 'Priya Shah',
      changelog: 'Receipt sharing and clearer payment retries.',
      store_notes: '• Share receipts from the order screen',
      config_snapshot: { rehearsal: true, workflow: 'release' },
      rehearsal: true,
      step_results: parseSteps(
        'build-android:1500-1080,build-ios:1080-420,artifacts:425-420,rehearse-play:420-380,rehearse-app-store:380-300:failed',
      ),
    },
  ],
  [
    B.rehearsalPassed,
    {
      trigger_type: 'manual',
      version_name: '2.5.2',
      version_code: 147,
      commit_title: 'Order tracking map',
      commit_author: 'Mina Patel',
      changelog: 'Order tracking map.',
      config_snapshot: { rehearsal: true },
      rehearsal: true,
      step_results: parseSteps(
        'build-android:3000-2580,artifacts:2585-2580,rehearse-play:2580-2540',
      ),
    },
  ],
  [
    B.succeeded8,
    {
      changelog: 'Fixes the checkout total on iPad.',
      store_notes:
        '• The checkout total is right on iPad again\n• Faster loading of your order history',
    },
  ],
  [
    B.succeeded7,
    { changelog: 'Order tracking on the home screen and smaller app size.' },
  ],
  [
    B.succeeded1,
    {
      version_name: '2.4.0',
      changelog: SHOP_CL,
      step_results: parseSteps(
        'flutter pub get:7500-7440,flutter analyze:7440-7380,flutter build apk --release:7380-7140,flutter test --coverage:7140-7020',
      ),
    },
  ],
  [
    B.succeeded2,
    {
      step_results: parseSteps(
        'flutter pub get:14400-14340,flutter build apk --debug:14340-14160',
      ),
    },
  ],
  [
    B.succeeded3,
    {
      trigger_type: 'manual',
      changelog: SHOP_CL,
      step_results: parseSteps(
        'flutter pub get:28800-28740,flutter build ipa --release:28740-28260',
      ),
    },
  ],
  [
    B.failedPublish1,
    {
      step_results: parseSteps(
        'checkout:3600-3590,flutter build appbundle --release:3590-3020,artifacts:3020-3000,publish-play:3000-2990:failed',
      ),
    },
  ],
  [
    B.failed1,
    {
      workflow: 'adhoc',
      step_results: parseSteps(
        'flutter pub get:43200-43140,flutter test:43140-43080:failed',
      ),
    },
  ],
  [
    B.failed2,
    {
      exit_code: 2,
      step_results: parseSteps(
        'flutter pub get:57600-57540,flutter build apk --debug:57540-57300:failed:2',
      ),
    },
  ],
  [
    B.deviceTestsFailed,
    {
      commit_title: 'Share receipts from the payment sheet',
      commit_author: 'Mina Patel',
      step_results: parseSteps(
        'Get packages:5400-5370,Unit tests:5370-5358,UI tests (iOS):5358-5190,UI tests (Android):5190-4980:failed',
      ),
    },
  ],
  [
    B.canceled1,
    {
      trigger_type: 'manual',
      step_results: parseSteps('flutter pub get:72000-71940'),
    },
  ],
  [
    B.timedOut1,
    {
      workflow: 'release',
      step_results: parseSteps(
        'flutter pub get:86400-86340,flutter analyze:86340-86280,flutter build apk --release:86280-84480:timed_out',
      ),
    },
  ],
  [
    B.succeeded6,
    {
      workflow: 'release',
      trigger_type: 'manual',
      changelog:
        'Adds saved payment methods, improves receipt sharing, and refreshes retry guidance.',
      step_results: parseSteps(
        'flutter analyze:172500-172440,Android release:172440-172080,iOS release:172080-171540',
      ),
    },
  ],
])

const BUILD_STATUSES = new Map<string, Build['status']>([
  ['running', 'running'],
  ['queued', 'queued'],
  ['succeeded', 'succeeded'],
  ['failed', 'failed'],
  ['canceled', 'canceled'],
  ['timed_out', 'timed_out'],
])

// id|pipeline|num|status|sha|queued,started,finished,updated|runner|branch|actor|event|ref
const BUILD_ROWS = `
${B.running1}|${P.shopAndroid}|142|running|a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0|300,180,,30|${R.macStudio}|main|mina-patel|push|refs/heads/main
${B.running2}|${P.paymentsAll}|47|running|f0e1d2c3b4a5f6e7d8c9b0a1f2e3d4c5b6a7f8e9|120,90,,15|${R.macMini}|main|demo+developer@oore.build||
${B.queued1}|${P.shopIos}|143|queued|a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0|60|||main|jordan-kim|push|refs/heads/main
${B.awaitingApproval1}|${P.shopIos}|144|queued|c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3|240||||octocat|tag_push|v2.4.0
${B.rehearsalFailed}|${P.paymentsAll}|48|failed|a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0|1560,1500,300|${R.macMini}|release/3.3.0|demo+developer@oore.build||
${B.rehearsalPassed}|${P.shopAndroid}|147|succeeded|b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0|3060,3000,2540|${R.macStudio}|main|demo+owner@oore.build||
${B.succeeded8}|${P.shopIos}|146|succeeded|f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5|1260,1200,240|${R.macStudio}|||tag_push|v2.5.1
${B.succeeded7}|${P.shopAndroid}|145|succeeded|e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4|5400,5340,4800|${R.macStudio}|main||push|refs/heads/main
${B.succeeded1}|${P.shopAndroid}|141|succeeded|b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1|7560,7500,7020|${R.macStudio}|main|octocat|push|refs/heads/main
${B.succeeded2}|${P.adminAndroid}|89|succeeded|c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2|14460,14400,14160|${R.linuxBuilder}|develop|priya-shah|push|
${B.succeeded3}|${P.shopIos}|140|succeeded|d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3|28860,28800,28260|${R.macStudio}|main|demo+owner@oore.build||
${B.failedPublish1}|${P.shopAndroid}|141|failed|b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6|3620,3600,2990|${R.macStudio}|main|mina-patel|push|refs/heads/main
${B.failed1}|${P.paymentsAll}|46|failed|e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4|43260,43200,43080|${R.macStudio}|feature/stripe-v3|jordan-kim|push|
${B.failed2}|${P.adminAndroid}|88|failed|f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5|57660,57600,57300|${R.linuxBuilder}|develop|octocat|push|
${B.deviceTestsFailed}|${P.paymentsAll}|47|failed|c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3|5430,5400,4980|${R.macStudio}|feature/receipt-sharing|mina-patel|pull_request|
${B.canceled1}|${P.shopAndroid}|139|canceled|a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6|72060,72000,71880|${R.macStudio}|release/1.5.0|demo+admin@oore.build||
${B.timedOut1}|${P.paymentsAll}|45|timed_out|b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7|86460,86400,84480|${R.macMini}|main|priya-shah|push|
${B.succeeded4}|${P.shopAndroid}|138|succeeded|c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8|100800,100740,100260|${R.macStudio}|main|mina-patel|push|
${B.succeeded5}|${P.adminAndroid}|87|succeeded|d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9|115200,115140,114900|${R.linuxBuilder}|develop|jordan-kim|push|
${B.succeeded6}|${P.paymentsAll}|44|succeeded|e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0|172560,172500,171540|${R.macStudio}|release/3.2.0|demo+developer@oore.build||
`
  .trim()
  .split('\n')

export const demoBuilds: Array<Build> = BUILD_ROWS.map((line) => {
  const [
    id,
    pipelineId,
    num,
    rawStatus,
    sha,
    times,
    runner,
    branch,
    actor,
    event,
    ref,
  ] = line.split('|')
  const [q, s, f, u] = times.split(',').map((n) => (n ? Number(n) : undefined))
  const status = BUILD_STATUSES.get(rawStatus) ?? 'succeeded'
  const queued = q ?? 0
  const item: Build = {
    id,
    project_id: PIPE_PROJECT.get(pipelineId) ?? PROJECT_IDS.flutterShop,
    pipeline_id: pipelineId,
    build_number: Number(num),
    status,
    trigger_type: 'webhook',
    commit_sha: sha,
    config_snapshot: {},
    exit_code: status === 'succeeded' ? 0 : status === 'failed' ? 1 : undefined,
    queued_at: ago(queued),
    created_at: ago(queued),
    updated_at: ago(u ?? f ?? queued),
    ...EXTRA.get(id),
  }
  if (s !== undefined) item.started_at = ago(s)
  if (f !== undefined) item.finished_at = ago(f)
  if (runner) item.runner_id = runner
  if (branch) item.branch = branch
  if (actor) item.trigger_actor = actor
  if (event) item.trigger_event = event
  if (ref) item.trigger_ref = ref
  return item
})

const HISTORY_APPS = [
  [P.shopAndroid, 'main', 137],
  [P.adminAndroid, 'develop', 86],
  [P.paymentsAll, 'main', 43],
] as const
const ACTORS = ['octocat', 'mina-patel', 'jordan-kim', 'priya-shah']
const SHOP_STEPS = [
  ['flutter pub get', 40],
  ['flutter analyze', 55],
  ['flutter build apk --release', 300],
  ['flutter test --coverage', 100],
] as const

function historyTrigger(
  index: number,
): Pick<Build, 'trigger_actor' | 'trigger_event' | 'trigger_type'> {
  if (index % 8 === 6)
    return { trigger_type: 'schedule', trigger_event: 'schedule' }
  if (index % 8 === 3) {
    return {
      trigger_type: 'manual',
      trigger_actor: 'demo+developer@oore.build',
    }
  }
  return {
    trigger_type: 'webhook',
    trigger_event: index % 4 === 1 ? 'pull_request' : 'push',
    trigger_actor: ACTORS[index % ACTORS.length],
  }
}

for (const [
  projectIndex,
  [pipelineId, branch, firstNum],
] of HISTORY_APPS.entries()) {
  for (let i = 0; i < 24; i += 1) {
    const age = 259_200 + i * 14_400 + projectIndex * 600
    const finish = age - 360 - ((i * 97 + projectIndex * 61) % 340)
    const status =
      i % 6 === 4 ? 'failed' : i % 6 === 5 ? 'canceled' : 'succeeded'
    let stepAge = age - 60
    demoBuilds.push({
      id: `build-demo-history-${projectIndex + 1}-${String(i + 1).padStart(2, '0')}`,
      project_id: PIPE_PROJECT.get(pipelineId) ?? PROJECT_IDS.flutterShop,
      pipeline_id: pipelineId,
      build_number: firstNum - i,
      status,
      ...historyTrigger(i),
      trigger_ref: `refs/heads/${branch}`,
      commit_sha: (projectIndex * 24 + i + 1).toString(16).padStart(40, '0'),
      branch,
      workflow:
        pipelineId === P.paymentsAll
          ? i % 3 === 1
            ? 'adhoc'
            : 'release'
          : undefined,
      changelog:
        i % 3 === 0
          ? 'Routine stability improvements and dependency updates.'
          : undefined,
      config_snapshot: {},
      runner_id: i % 2 === 0 ? R.macStudio : R.macMini,
      exit_code:
        status === 'succeeded' ? 0 : status === 'failed' ? 1 : undefined,
      step_results:
        projectIndex === 0 && status !== 'canceled'
          ? SHOP_STEPS.map(([name, secs], si) => {
              const dur = secs + (((i + 1) * (si + 3) * 7) % 21) - 10
              const res = step(name, stepAge, stepAge - dur)
              stepAge -= dur
              return res
            })
          : undefined,
      queued_at: ago(age),
      started_at: ago(age - 60),
      finished_at: ago(finish),
      created_at: ago(age),
      updated_at: ago(finish),
    })
  }
}

const COMMIT_TITLES = [
  'Fix saved addresses on checkout',
  'Add order tracking map',
  'Bump flutter_stripe to 11.2',
  'Cache product images offline',
  'Show delivery slots in local time',
  'Fix crash when the cart is empty',
  'Add Hindi translations',
  'Speed up the home feed',
  'Retry payments after a timeout',
  'Tidy up the settings screen',
  'Support dark mode in receipts',
  'Fix login on Android 15',
]
const AUTHORS = new Map([
  ['octocat', 'Mona Lisa'],
  ['mina-patel', 'Mina Patel'],
  ['jordan-kim', 'Jordan Kim'],
  ['priya-shah', 'Priya Shah'],
])
const VERSION_NAMES = new Map<string, string>([
  [PROJECT_IDS.flutterShop, '2.5.1'],
  [PROJECT_IDS.internalAdmin, '1.8.2'],
  [PROJECT_IDS.nativePayments, '3.2.0'],
])

for (const item of demoBuilds) {
  if (item.started_at) {
    item.commit_title ??=
      COMMIT_TITLES[item.build_number % COMMIT_TITLES.length]
    item.commit_author ??= AUTHORS.get(item.trigger_actor ?? '') ?? 'Mina Patel'
    item.version_name ??= VERSION_NAMES.get(item.project_id) ?? '1.0.0'
    item.version_code ??= item.build_number
  }
  if (item.status === 'canceled' && item.id.startsWith('build-demo-history')) {
    const newer = demoBuilds.find(
      (c) =>
        c.pipeline_id === item.pipeline_id &&
        c.build_number === item.build_number + 1,
    )
    if (newer)
      item.superseded_by = { id: newer.id, build_number: newer.build_number }
  }
}

const ev = (build_id: string, spec: string): Array<BuildEvent> =>
  spec
    .trim()
    .split('\n')
    .map((line) => {
      const [id, to, createdAgo, from, actor, reason] = line.split('|')
      const item: BuildEvent = {
        id,
        build_id,
        to_status: BUILD_STATUSES.get(to) ?? 'queued',
        created_at: ago(Number(createdAgo)),
      }
      if (from) item.from_status = BUILD_STATUSES.get(from)
      if (actor) item.actor = actor
      if (reason) item.reason = reason
      return item
    })

export const demoBuildEvents = {
  [B.awaitingApproval1]: ev(
    B.awaitingApproval1,
    `evt-approval-001|queued|240||octocat|webhook: tag_push; waiting for approval`,
  ),
  [B.running1]: ev(
    B.running1,
    `evt-001|queued|300
evt-002|running|180|queued|scheduler`,
  ),
  [B.succeeded1]: ev(
    B.succeeded1,
    `evt-010|queued|7560
evt-011|running|7500|queued|scheduler
evt-012|succeeded|7020|running`,
  ),
  [B.failed1]: ev(
    B.failed1,
    `evt-020|queued|43260
evt-021|running|43200|queued|scheduler
evt-022|failed|43080|running||flutter test exited with code 1`,
  ),
  [B.canceled1]: ev(
    B.canceled1,
    `evt-030|queued|72060
evt-031|running|72000|queued|scheduler
evt-032|canceled|71880|running|${USER_IDS.admin}|Canceled by user`,
  ),
} satisfies Record<string, Array<BuildEvent>>
