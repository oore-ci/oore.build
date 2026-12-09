import type { AiSettings, BuildExplanation } from '@oore/client/models'
import { BUILD_IDS, ago } from '../seed'

/** The owner turned on Claude explanations, with failures explained as they happen. */
export const demoAiSettings: AiSettings = {
  enabled: true,
  auto_explain: true,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  has_api_key: true,
  api_key_last4: '7Qx2',
  calls_today: 14,
  daily_limit: 200,
  updated_at: ago(86_400 * 3),
}

/** Explanations already written, as auto-explain would leave them. */
export const demoBuildExplanations = {
  [BUILD_IDS.failed2]: {
    build_id: BUILD_IDS.failed2,
    status: 'ready',
    summary: 'The Android app’s Kotlin code did not compile.',
    cause:
      'Gradle stopped at `:app:compileDebugKotlin`, so the error is in Kotlin under `android/app/src`, not in Dart. The log cuts the compiler message, but this usually follows a plugin update that needs a newer Kotlin Gradle plugin than the project declares.',
    fix_steps: [
      'Run `flutter build apk --debug -v` locally to see the full Kotlin error.',
      'If it names a plugin, raise `org.jetbrains.kotlin.android` in `android/settings.gradle` to the version the plugin asks for.',
      'Commit the change and run the pipeline again.',
    ],
    category: 'code',
    confidence: 'medium',
    relevant_lines: [
      "Execution failed for task ':app:compileDebugKotlin'.",
      '> Compilation error. See log for more details',
    ],
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    requested_at: ago(3600 * 5 - 30),
    finished_at: ago(3600 * 5 - 70),
  },
} satisfies Partial<Record<string, BuildExplanation>>

/** What the demo model answers when someone asks, by build. */
type DemoAnswer = Pick<
  BuildExplanation,
  | 'summary'
  | 'cause'
  | 'fix_steps'
  | 'category'
  | 'confidence'
  | 'relevant_lines'
>

export const demoExplanationAnswers = new Map<string, DemoAnswer>([
  [
    BUILD_IDS.failed1,
    {
      summary: 'A Stripe v3 test expects a declined payment but gets pending.',
      cause:
        'In `test/stripe_v3/handler_test.dart`, StripeV3Handler returns `PaymentStatus.pending` for an expired card where the test expects `declined`. The stripe_sdk 3.0.0 upgrade on this branch reports card errors asynchronously, so the handler now sees pending first. The checkout timeout test also failed, but it is marked flaky and failed on builds #42 and #45 too.',
      fix_steps: [
        'In `StripeV3Handler`, map the `requires_payment_method` status with a `card_declined` error to `PaymentStatus.declined`.',
        'Run `flutter test test/stripe_v3/handler_test.dart` locally.',
        'Push the fix; the checkout timeout test is flaky and needs no change here.',
      ],
      category: 'code',
      confidence: 'high',
      relevant_lines: [
        '00:05 +38 -1: test/stripe_v3/handler_test.dart: StripeV3Handler rejects an expired card [E]',
        '  Expected: PaymentStatus:<PaymentStatus.declined>',
        '    Actual: PaymentStatus:<PaymentStatus.pending>',
      ],
    },
  ],
])
