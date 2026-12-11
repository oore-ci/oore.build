import { HttpResponse } from 'msw'
import * as z from 'zod'
import type {
  BuildFailureHint,
  BuildTrendsResponse,
  ReleaseFreeze,
} from '@oore/client/models'

import { demoApi } from './api'
import { requireDemoProjectPermission } from '../authorization'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { BUILD_IDS, PIPELINE_IDS, PROJECT_IDS, ago } from '../seed'
import { demoState } from '../state'
import { demoDelay, demoError, parseBody } from './helpers'

const DAY = 86_400

const freezeSchema = z.object({
  project_id: z.string().nullish(),
  reason: z.string(),
})

/** The freeze that holds an app's releases, for the release handlers. */
export function demoActiveFreeze(projectId: string): ReleaseFreeze | null {
  const all = [...demoState.releaseFreezes.values()]
  return (
    all.find((freeze) => freeze.project_id === projectId) ??
    all.find((freeze) => !freeze.project_id) ??
    null
  )
}

export function demoFrozenResponse(freeze: ReleaseFreeze) {
  return demoError(
    `${freeze.project_name ? `${freeze.project_name} is frozen` : 'Releases are frozen'}: ${freeze.reason}. Lift the freeze to continue`,
    'release_frozen',
    409,
  )
}

const FAILURE_HINTS = new Map<string, BuildFailureHint>([
  [
    BUILD_IDS.failed2,
    {
      step: null,
      line: "Execution failed for task ':app:compileDebugKotlin'.",
      sequence: 6,
      category: 'gradle',
      cause: 'Kotlin code in the Android app failed to compile.',
      fix: 'Run `flutter build apk` locally to see the compiler error; a plugin update often needs a newer Kotlin Gradle plugin.',
    },
  ],
])

function demoTrends(days: number): BuildTrendsResponse {
  return {
    window_days: days,
    flaky_tests: [
      {
        project_id: PROJECT_IDS.nativePayments,
        project_name: 'NativePayments',
        pipeline_id: PIPELINE_IDS.paymentsAll,
        pipeline_name: 'Multi-platform Release',
        suite: 'test/payment_flow_test.dart',
        name: 'card payment times out on slow network',
        occurrences: 3,
        failed_build_id: BUILD_IDS.failed1,
        failed_build_number: 46,
        passed_build_id: BUILD_IDS.succeeded3,
        passed_build_number: 47,
        last_seen_at: ago(DAY / 2),
      },
      {
        project_id: PROJECT_IDS.flutterShop,
        project_name: 'FlutterShop',
        pipeline_id: PIPELINE_IDS.shopAndroid,
        pipeline_name: 'Android Release',
        suite: 'test/cart_test.dart',
        name: 'restores the cart after sign-in',
        occurrences: 1,
        failed_build_id: BUILD_IDS.timedOut1,
        failed_build_number: 139,
        passed_build_id: BUILD_IDS.succeeded1,
        passed_build_number: 140,
        last_seen_at: ago(3 * DAY),
      },
    ],
    slower_steps: [
      {
        project_id: PROJECT_IDS.flutterShop,
        project_name: 'FlutterShop',
        pipeline_id: PIPELINE_IDS.shopIos,
        pipeline_name: 'iOS Release',
        step: 'flutter build ipa',
        before_seconds: 412,
        after_seconds: 598,
        builds: 24,
      },
    ],
  }
}

export const releaseFreezeHandlers = [
  demoApi.listReleaseFreezes(async ({ request }) => {
    await demoDelay(100)
    const persona = getDemoPersonaFromRequest(request)
    return HttpResponse.json({
      freezes: [...demoState.releaseFreezes.values()].filter(
        (freeze) =>
          !freeze.project_id || getDemoProjectRole(persona, freeze.project_id),
      ),
    })
  }),

  demoApi.setReleaseFreeze(async ({ request }) => {
    const body = await parseBody(request, freezeSchema)
    if (body.project_id) {
      const forbidden = requireDemoProjectPermission(
        request,
        body.project_id,
        'projects:write',
      )
      if (forbidden) return forbidden
    }
    const scope = body.project_id ?? '*'
    const freeze: ReleaseFreeze = {
      id: `freeze-demo-${scope}`,
      project_id: body.project_id ?? null,
      project_name: body.project_id
        ? (demoState.projects.find((p) => p.id === body.project_id)?.name ??
          null)
        : null,
      reason: body.reason.trim(),
      created_by_email: getDemoPersonaFromRequest(request).email,
      created_at: ago(0),
    }
    demoState.releaseFreezes.set(scope, freeze)
    return HttpResponse.json(freeze)
  }),

  demoApi.deleteReleaseFreeze(({ params }) => {
    for (const [scope, freeze] of demoState.releaseFreezes) {
      if (freeze.id === params.freeze_id) {
        demoState.releaseFreezes.delete(scope)
      }
    }
    return new HttpResponse(null, { status: 204 })
  }),

  demoApi.getBuildFailureHint(async ({ params }) => {
    await demoDelay(150)
    return HttpResponse.json({
      hint: FAILURE_HINTS.get(String(params.build_id)) ?? null,
    })
  }),

  demoApi.getBuildTrends(async ({ request }) => {
    await demoDelay(200)
    const days = Number(new URL(request.url).searchParams.get('days') ?? 30)
    return HttpResponse.json(demoTrends(days))
  }),
]
