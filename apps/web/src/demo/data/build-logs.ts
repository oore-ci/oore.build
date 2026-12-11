import { BUILD_IDS } from '../seed'
import type { BuildLogChunk } from '@oore/client/models'

/** Log lines, with the lines at `stderrAt` on stderr. */
function lines(
  contents: Array<string>,
  stderrAt: Array<number> = [],
  startSequence = 0,
): Array<BuildLogChunk> {
  return contents.map((content, index) => ({
    sequence: startSequence + index,
    content,
    stream: stderrAt.includes(index) ? 'stderr' : 'stdout',
  }))
}

const flutterBuildLogs = lines(
  [
    '$ flutter pub get',
    'Resolving dependencies...',
    '  cached_network_image 3.3.1 (3.4.1 available)',
    '  dio 5.4.3+1',
    '  flutter_bloc 8.1.6',
    '  freezed_annotation 2.4.4',
    '  go_router 14.2.7',
    'Got dependencies!',
    '',
    '$ flutter analyze --no-fatal-infos',
    'Analyzing flutter_shop...',
    '',
    "  info - Unused import: 'package:flutter/foundation.dart' - lib/utils/logger.dart:3:8 - unused_import",
    '',
    '1 issue found. (1 info)',
    '',
    '$ flutter build apk --release --split-per-abi',
    "Running Gradle task 'assembleRelease'...",
    'Note: Some input files use or override a deprecated API.',
    'Note: Recompile with -Xlint:deprecation for details.',
    'Note: Some input files use unchecked or unsafe operations.',
    'Font asset "MaterialIcons-Regular.otf" was tree-shaken, reducing it from 1645184 to 4076 bytes (99.8% reduction).',
    "Running Gradle task 'assembleRelease'... 41.3s",
    '✓ Built build/app/outputs/flutter-apk/app-armeabi-v7a-release.apk (18.2 MB)',
    '✓ Built build/app/outputs/flutter-apk/app-arm64-v8a-release.apk (19.1 MB)',
    '✓ Built build/app/outputs/flutter-apk/app-x86_64-release.apk (19.4 MB)',
    '',
    '$ flutter test --coverage',
    '00:03 +12: All tests passed!',
    'Test coverage: 87.3%',
    '',
    'Build completed successfully.',
  ],
  [18, 19, 20],
)

const failedBuildLogs = lines(
  [
    '$ flutter pub get',
    'Resolving dependencies...',
    '  stripe_sdk 3.0.0',
    'Got dependencies!',
    '',
    '$ flutter test',
    '00:04 +38: test/stripe_v3/handler_test.dart: StripeV3Handler confirms a payment intent',
    '00:05 +38 -1: test/stripe_v3/handler_test.dart: StripeV3Handler rejects an expired card [E]',
    '  Expected: PaymentStatus:<PaymentStatus.declined>',
    '    Actual: PaymentStatus:<PaymentStatus.pending>',
    '00:09 +41 -2: test/checkout/checkout_flow_test.dart: Checkout retries after a network timeout [E]',
    '  TimeoutException after 0:00:05.000000: Future not completed',
    '00:11 +44 ~1 -2: Some tests failed.',
    '[oore-tests] 47 tests: 44 passed, 2 failed, 1 skipped',
    'Build failed: flutter test exited with code 1',
  ],
  [7, 8, 9, 10, 11, 12, 14],
)

function withStepMarkers(
  steps: Array<{
    name: string
    command: string
    status: string
    logs: Array<BuildLogChunk>
  }>,
): Array<BuildLogChunk> {
  let sequence = 0
  return steps.flatMap((step) => [
    {
      sequence: sequence++,
      content: `[oore-step] ${JSON.stringify({ event: 'start', name: step.name, command: step.command })}`,
      stream: 'stdout',
    },
    ...step.logs.map((log) => ({ ...log, sequence: sequence++ })),
    // A running step has no end marker yet.
    ...(step.status === 'running'
      ? []
      : [
          {
            sequence: sequence++,
            content: `[oore-step] ${JSON.stringify({ event: 'end', name: step.name, status: step.status })}`,
            stream: 'stdout' as const,
          },
        ]),
  ])
}

const succeededBuildLogsWithSteps = withStepMarkers([
  {
    name: 'flutter pub get',
    command: 'flutter pub get',
    status: 'succeeded',
    logs: flutterBuildLogs.slice(0, 9),
  },
  {
    name: 'flutter analyze',
    command: 'flutter analyze --no-fatal-infos',
    status: 'succeeded',
    logs: flutterBuildLogs.slice(9, 16),
  },
  {
    name: 'flutter build apk --release',
    command: 'flutter build apk --release --split-per-abi',
    status: 'succeeded',
    logs: flutterBuildLogs.slice(16, 27),
  },
  {
    name: 'flutter test --coverage',
    command: 'flutter test --coverage',
    status: 'succeeded',
    logs: flutterBuildLogs.slice(27),
  },
])

// Named like a real v1 build: the runner's own steps, then `<stage>-<n>`.
const runningBuildLogsWithSteps = withStepMarkers([
  {
    name: 'checkout',
    command: 'git checkout a1b2c3d',
    status: 'succeeded',
    logs: lines(['HEAD is now at a1b2c3d']),
  },
  {
    name: 'vm-start',
    command: 'Start a clean Tart VM for this build',
    status: 'succeeded',
    logs: lines(['VM is ready']),
  },
  {
    name: 'pre_build-1',
    command: 'flutter pub get',
    status: 'succeeded',
    logs: flutterBuildLogs.slice(0, 9),
  },
  {
    name: 'pre_build-2',
    command: 'flutter analyze --no-fatal-infos',
    status: 'succeeded',
    logs: flutterBuildLogs.slice(9, 16),
  },
  {
    name: 'build-1',
    command: 'flutter build apk --release --split-per-abi',
    status: 'running',
    logs: flutterBuildLogs.slice(16, 20),
  },
])

const failedBuildLogsWithSteps = withStepMarkers([
  {
    name: 'flutter pub get',
    command: 'flutter pub get',
    status: 'succeeded',
    logs: failedBuildLogs.slice(0, 5),
  },
  {
    name: 'flutter test',
    command: 'flutter test',
    status: 'failed',
    logs: failedBuildLogs.slice(5),
  },
])

const deviceTestsFailedLogs = withStepMarkers([
  {
    name: 'Get packages',
    command: 'flutter pub get',
    status: 'succeeded',
    logs: lines(['Resolving dependencies...', 'Got dependencies!']),
  },
  {
    name: 'Unit tests',
    command: 'flutter test',
    status: 'succeeded',
    logs: lines([
      '00:11 +58: All tests passed!',
      '[oore-tests] 58 tests: 58 passed, 0 failed, 0 skipped',
    ]),
  },
  {
    name: 'UI tests (iOS)',
    command: 'flutter test integration_test -d "$OORE_DEVICE_ID"',
    status: 'succeeded',
    logs: lines([
      '[oore-device] This step runs on an iOS simulator, created for it and removed after',
      '[oore-device] booting iPhone 16 (iOS 18.2)',
      '[oore-device] iPhone 16 (iOS 18.2) is ready after 41s (5B7E0C9A-3F21-4D8E-9A61-2C4F8E7D1B03)',
      'Running Xcode build...',
      'Xcode build done.                                           62.4s',
      '01:52 +12: All tests passed!',
      '[oore-tests] 12 tests: 12 passed, 0 failed, 0 skipped',
      '[oore-device] removed iPhone 16 (iOS 18.2)',
    ]),
  },
  {
    name: 'UI tests (Android)',
    command: 'flutter test integration_test -d "$OORE_DEVICE_ID"',
    status: 'failed',
    logs: lines(
      [
        '[oore-device] This step runs on an Android emulator, created for it and removed after',
        '[oore-device] booting pixel_7 (API 36) as emulator-5554',
        '[oore-device] pixel_7 (API 36) is ready after 74s (emulator-5554)',
        "Running Gradle task 'assembleDebug'...                       48.1s",
        '01:31 +10 -1: integration_test/checkout_test.dart: Checkout shares the receipt after paying [E]',
        '  The finder "Found 0 widgets with text "Share receipt": []" could not find any matching widgets.',
        '01:44 +11 -1: Some tests failed.',
        '[oore-tests] 12 tests: 11 passed, 1 failed, 0 skipped',
        '[oore-device] saved a screenshot of the device: .oore/device-captures/UI-tests--Android-.png',
        '[oore-device] removed pixel_7 (API 36)',
        '[oore-device] Uploaded the failure screenshot as the artifact device-failure-UI-tests--Android-.png',
      ],
      [5],
    ),
  },
])

const failedPublishLogs = withStepMarkers([
  {
    name: 'checkout',
    command: 'git checkout b7c8d9e',
    status: 'succeeded',
    logs: lines(['HEAD is now at b7c8d9e']),
  },
  {
    name: 'flutter build appbundle --release',
    command: 'flutter build appbundle --release',
    status: 'succeeded',
    logs: lines([
      "Running Gradle task 'bundleRelease'...",
      '✓ Built build/app/outputs/bundle/release/app-release.aab (38.2 MB)',
    ]),
  },
  {
    name: 'artifacts',
    command: 'Upload artifacts',
    status: 'succeeded',
    logs: lines(['Found 1 artifact(s) to upload']),
  },
  {
    name: 'publish-play',
    command: 'Upload the App Bundle to Google Play',
    status: 'failed',
    logs: lines(
      [
        '[oore-publish] Google Play rejected the request (403): The caller does not have permission',
      ],
      [0],
    ),
  },
])

const GRADLE_MODULES = [
  'app',
  'cached_network_image',
  'connectivity_plus',
  'firebase_core',
  'firebase_messaging',
  'flutter_secure_storage',
  'image_picker_android',
  'mobile_scanner',
  'path_provider_android',
  'share_plus',
  'shared_preferences_android',
  'sqflite_android',
  'url_launcher_android',
  'webview_flutter_android',
]

const GRADLE_TASKS = [
  'preBuild',
  'preDebugBuild',
  'generateDebugBuildConfig',
  'generateDebugResValues',
  'processDebugManifest',
  'compileDebugAidl',
  'packageDebugResources',
  'parseDebugLocalResources',
  'generateDebugRFile',
  'compileDebugKotlin',
  'javaPreCompileDebug',
  'compileDebugJavaWithJavac',
  'bundleLibCompileToJarDebug',
  'mergeDebugJniLibFolders',
  'mergeDebugNativeLibs',
  'stripDebugDebugSymbols',
  'copyDebugJniLibsProjectOnly',
  'extractDebugAnnotations',
  'mergeDebugGeneratedProguardFiles',
  'mergeDebugConsumerProguardFiles',
  'mergeDebugJavaResource',
  'syncDebugLibJars',
  'bundleDebugAar',
  'assembleDebug',
]

/** What Gradle prints for a debug build of an app with a dozen plugins. */
function gradleTaskLines(): Array<string> {
  return GRADLE_MODULES.filter((module) => module !== 'app').flatMap(
    (module, moduleIndex) =>
      GRADLE_TASKS.map((task, taskIndex) =>
        (moduleIndex + taskIndex) % 5 === 0
          ? `> Task :${module}:${task} UP-TO-DATE`
          : `> Task :${module}:${task}`,
      ),
  )
}

// A Gradle build that fails late: a few hundred task lines, then the error.
const gradleFailureLogs = withStepMarkers([
  {
    name: 'flutter pub get',
    command: 'flutter pub get',
    status: 'succeeded',
    logs: lines([
      '$ flutter pub get',
      'Resolving dependencies...',
      'Got dependencies!',
    ]),
  },
  {
    name: 'flutter build apk --debug',
    command: 'flutter build apk --debug',
    status: 'failed',
    logs: lines([
      '$ flutter build apk --debug',
      "Running Gradle task 'assembleDebug'...",
      ...gradleTaskLines(),
      '> Task :app:preBuild UP-TO-DATE',
      '> Task :app:preDebugBuild UP-TO-DATE',
      '> Task :app:generateDebugBuildConfig',
      '> Task :app:processDebugMainManifest',
      '> Task :app:mergeDebugResources',
      '> Task :app:processDebugResources',
      '> Task :app:compileDebugKotlin FAILED',
      'e: file:///Users/oore/work/internal_admin/android/app/src/main/kotlin/build/oore/admin/DeliverySlots.kt:42:31 Unresolved reference: toLocalDateTime',
      'e: file:///Users/oore/work/internal_admin/android/app/src/main/kotlin/build/oore/admin/DeliverySlots.kt:57:18 Type mismatch: inferred type is String but Instant was expected',
      '',
      'FAILURE: Build failed with an exception.',
      '',
      '* What went wrong:',
      "Execution failed for task ':app:compileDebugKotlin'.",
      '> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.GradleCompilerRunnerWithWorkers$GradleKotlinCompilerWorkAction',
      '   > Compilation error. See log for more details',
      '',
      '* Try:',
      '> Run with --stacktrace option to get the stack trace.',
      '',
      'BUILD FAILED in 3m 52s',
      '319 actionable tasks: 247 executed, 72 up-to-date',
      'Build failed: flutter build apk exited with code 2',
    ]),
  },
])

export const demoBuildLogs = {
  [BUILD_IDS.failedPublish1]: failedPublishLogs,
  [BUILD_IDS.running1]: runningBuildLogsWithSteps,
  [BUILD_IDS.running2]: flutterBuildLogs.slice(0, 8),
  [BUILD_IDS.succeeded1]: succeededBuildLogsWithSteps,
  [BUILD_IDS.succeeded2]: flutterBuildLogs
    .slice(0, 8)
    .concat(
      lines(
        [
          '$ flutter build apk --debug',
          "Running Gradle task 'assembleDebug'...",
          '✓ Built build/app/outputs/flutter-apk/app-debug.apk (42.6 MB)',
          'Build completed successfully.',
        ],
        [],
        8,
      ),
    ),
  [BUILD_IDS.failed1]: failedBuildLogsWithSteps,
  [BUILD_IDS.deviceTestsFailed]: deviceTestsFailedLogs,
  [BUILD_IDS.failed2]: gradleFailureLogs,
} satisfies Record<string, Array<BuildLogChunk>>
