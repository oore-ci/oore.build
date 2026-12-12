import { BUILD_IDS } from '../seed'
import type { BuildLogChunk } from '@oore/client/models'

const lines = (
  contents: Array<string>,
  stderrAt: Array<number> = [],
  start = 0,
): Array<BuildLogChunk> =>
  contents.map((content, i) => ({
    sequence: start + i,
    content,
    stream: stderrAt.includes(i) ? 'stderr' : 'stdout',
  }))

const block = (text: string, stderrAt: Array<number> = [], start = 0) =>
  lines(text.split('\n'), stderrAt, start)

const flutterBuildLogs = block(
  `$ flutter pub get
Resolving dependencies...
  cached_network_image 3.3.1 (3.4.1 available)
  dio 5.4.3+1
  flutter_bloc 8.1.6
  freezed_annotation 2.4.4
  go_router 14.2.7
Got dependencies!

$ flutter analyze --no-fatal-infos
Analyzing flutter_shop...

  info - Unused import: 'package:flutter/foundation.dart' - lib/utils/logger.dart:3:8 - unused_import

1 issue found. (1 info)

$ flutter build apk --release --split-per-abi
Running Gradle task 'assembleRelease'...
Note: Some input files use or override a deprecated API.
Note: Recompile with -Xlint:deprecation for details.
Note: Some input files use unchecked or unsafe operations.
Font asset "MaterialIcons-Regular.otf" was tree-shaken, reducing it from 1645184 to 4076 bytes (99.8% reduction).
Running Gradle task 'assembleRelease'... 41.3s
✓ Built build/app/outputs/flutter-apk/app-armeabi-v7a-release.apk (18.2 MB)
✓ Built build/app/outputs/flutter-apk/app-arm64-v8a-release.apk (19.1 MB)
✓ Built build/app/outputs/flutter-apk/app-x86_64-release.apk (19.4 MB)

$ flutter test --coverage
00:03 +12: All tests passed!
Test coverage: 87.3%

Build completed successfully.`,
  [18, 19, 20],
)

const failedBuildLogs = block(
  `$ flutter pub get
Resolving dependencies...
  stripe_sdk 3.0.0
Got dependencies!

$ flutter test
00:04 +38: test/stripe_v3/handler_test.dart: StripeV3Handler confirms a payment intent
00:05 +38 -1: test/stripe_v3/handler_test.dart: StripeV3Handler rejects an expired card [E]
  Expected: PaymentStatus:<PaymentStatus.declined>
    Actual: PaymentStatus:<PaymentStatus.pending>
00:09 +41 -2: test/checkout/checkout_flow_test.dart: Checkout retries after a network timeout [E]
  TimeoutException after 0:00:05.000000: Future not completed
00:11 +44 ~1 -2: Some tests failed.
[oore-tests] 47 tests: 44 passed, 2 failed, 1 skipped
Build failed: flutter test exited with code 1`,
  [7, 8, 9, 10, 11, 12, 14],
)

type StepLog = readonly [string, string, string, Array<BuildLogChunk>]

function withSteps(steps: Array<StepLog>): Array<BuildLogChunk> {
  let seq = 0
  return steps.flatMap(([name, command, status, stepLogs]) => [
    {
      sequence: seq++,
      content: `[oore-step] ${JSON.stringify({ event: 'start', name, command })}`,
      stream: 'stdout',
    },
    ...stepLogs.map((log) => ({ ...log, sequence: seq++ })),
    ...(status === 'running'
      ? []
      : [
          {
            sequence: seq++,
            content: `[oore-step] ${JSON.stringify({ event: 'end', name, status })}`,
            stream: 'stdout' as const,
          },
        ]),
  ])
}

/** Parses `=== name | command | status ===` sections; `!` prefixes stderr lines. */
function stepped(script: string): Array<BuildLogChunk> {
  const parts = script.trim().split(/^=== (.+) ===$/m)
  const steps: Array<StepLog> = []
  for (let i = 1; i < parts.length; i += 2) {
    const [name, command, status = 'succeeded'] = parts[i].split(' | ')
    const raw = parts[i + 1].replace(/^\n|\n$/g, '').split('\n')
    const stderrAt: Array<number> = []
    const content = raw.map((line, idx) => {
      if (!line.startsWith('!')) return line
      stderrAt.push(idx)
      return line.slice(1)
    })
    steps.push([name, command || name, status, lines(content, stderrAt)])
  }
  return withSteps(steps)
}

const GRADLE_MODULES =
  'cached_network_image connectivity_plus firebase_core firebase_messaging flutter_secure_storage image_picker_android mobile_scanner path_provider_android share_plus shared_preferences_android sqflite_android url_launcher_android webview_flutter_android'.split(
    ' ',
  )
const GRADLE_TASKS =
  'preBuild preDebugBuild generateDebugBuildConfig generateDebugResValues processDebugManifest compileDebugAidl packageDebugResources parseDebugLocalResources generateDebugRFile compileDebugKotlin javaPreCompileDebug compileDebugJavaWithJavac bundleLibCompileToJarDebug mergeDebugJniLibFolders mergeDebugNativeLibs stripDebugDebugSymbols copyDebugJniLibsProjectOnly extractDebugAnnotations mergeDebugGeneratedProguardFiles mergeDebugConsumerProguardFiles mergeDebugJavaResource syncDebugLibJars bundleDebugAar assembleDebug'.split(
    ' ',
  )
const gradleTaskLines = GRADLE_MODULES.flatMap((mod, mi) =>
  GRADLE_TASKS.map((task, ti) =>
    (mi + ti) % 5 === 0
      ? `> Task :${mod}:${task} UP-TO-DATE`
      : `> Task :${mod}:${task}`,
  ),
).join('\n')

export const demoBuildLogs = {
  [BUILD_IDS.failedPublish1]: stepped(`
=== checkout | git checkout b7c8d9e ===
HEAD is now at b7c8d9e
=== flutter build appbundle --release ===
Running Gradle task 'bundleRelease'...
✓ Built build/app/outputs/bundle/release/app-release.aab (38.2 MB)
=== artifacts | Upload artifacts ===
Found 1 artifact(s) to upload
=== publish-play | Upload the App Bundle to Google Play | failed ===
![oore-publish] Google Play rejected the request (403): The caller does not have permission`),
  [BUILD_IDS.running1]: withSteps([
    [
      'checkout',
      'git checkout a1b2c3d',
      'succeeded',
      lines(['HEAD is now at a1b2c3d']),
    ],
    [
      'vm-start',
      'Start a clean Tart VM for this build',
      'succeeded',
      lines(['VM is ready']),
    ],
    [
      'pre_build-1',
      'flutter pub get',
      'succeeded',
      flutterBuildLogs.slice(0, 9),
    ],
    [
      'pre_build-2',
      'flutter analyze --no-fatal-infos',
      'succeeded',
      flutterBuildLogs.slice(9, 16),
    ],
    [
      'build-1',
      'flutter build apk --release --split-per-abi',
      'running',
      flutterBuildLogs.slice(16, 20),
    ],
  ]),
  [BUILD_IDS.running2]: flutterBuildLogs.slice(0, 8),
  [BUILD_IDS.succeeded1]: withSteps([
    [
      'flutter pub get',
      'flutter pub get',
      'succeeded',
      flutterBuildLogs.slice(0, 9),
    ],
    [
      'flutter analyze',
      'flutter analyze --no-fatal-infos',
      'succeeded',
      flutterBuildLogs.slice(9, 16),
    ],
    [
      'flutter build apk --release',
      'flutter build apk --release --split-per-abi',
      'succeeded',
      flutterBuildLogs.slice(16, 27),
    ],
    [
      'flutter test --coverage',
      'flutter test --coverage',
      'succeeded',
      flutterBuildLogs.slice(27),
    ],
  ]),
  [BUILD_IDS.succeeded2]: flutterBuildLogs.slice(0, 8).concat(
    block(
      `$ flutter build apk --debug
Running Gradle task 'assembleDebug'...
✓ Built build/app/outputs/flutter-apk/app-debug.apk (42.6 MB)
Build completed successfully.`,
      [],
      8,
    ),
  ),
  [BUILD_IDS.failed1]: withSteps([
    [
      'flutter pub get',
      'flutter pub get',
      'succeeded',
      failedBuildLogs.slice(0, 5),
    ],
    ['flutter test', 'flutter test', 'failed', failedBuildLogs.slice(5)],
  ]),
  [BUILD_IDS.deviceTestsFailed]: stepped(`
=== Get packages | flutter pub get ===
Resolving dependencies...
Got dependencies!
=== Unit tests | flutter test ===
00:11 +58: All tests passed!
[oore-tests] 58 tests: 58 passed, 0 failed, 0 skipped
=== UI tests (iOS) | flutter test integration_test -d "$OORE_DEVICE_ID" ===
[oore-device] This step runs on an iOS simulator, created for it and removed after
[oore-device] booting iPhone 16 (iOS 18.2)
[oore-device] iPhone 16 (iOS 18.2) is ready after 41s (5B7E0C9A-3F21-4D8E-9A61-2C4F8E7D1B03)
Running Xcode build...
Xcode build done.                                           62.4s
01:52 +12: All tests passed!
[oore-tests] 12 tests: 12 passed, 0 failed, 0 skipped
[oore-device] removed iPhone 16 (iOS 18.2)
=== UI tests (Android) | flutter test integration_test -d "$OORE_DEVICE_ID" | failed ===
[oore-device] This step runs on an Android emulator, created for it and removed after
[oore-device] booting pixel_7 (API 36) as emulator-5554
[oore-device] pixel_7 (API 36) is ready after 74s (emulator-5554)
Running Gradle task 'assembleDebug'...                       48.1s
01:31 +10 -1: integration_test/checkout_test.dart: Checkout shares the receipt after paying [E]
!  The finder "Found 0 widgets with text "Share receipt": []" could not find any matching widgets.
01:44 +11 -1: Some tests failed.
[oore-tests] 12 tests: 11 passed, 1 failed, 0 skipped
[oore-device] saved a screenshot of the device: .oore/device-captures/UI-tests--Android-.png
[oore-device] removed pixel_7 (API 36)
[oore-device] Uploaded the failure screenshot as the artifact device-failure-UI-tests--Android-.png`),
  [BUILD_IDS.failed2]: stepped(`
=== flutter pub get ===
$ flutter pub get
Resolving dependencies...
Got dependencies!
=== flutter build apk --debug | flutter build apk --debug | failed ===
$ flutter build apk --debug
Running Gradle task 'assembleDebug'...
${gradleTaskLines}
> Task :app:preBuild UP-TO-DATE
> Task :app:preDebugBuild UP-TO-DATE
> Task :app:generateDebugBuildConfig
> Task :app:processDebugMainManifest
> Task :app:mergeDebugResources
> Task :app:processDebugResources
> Task :app:compileDebugKotlin FAILED
e: file:///Users/oore/work/internal_admin/android/app/src/main/kotlin/build/oore/admin/DeliverySlots.kt:42:31 Unresolved reference: toLocalDateTime
e: file:///Users/oore/work/internal_admin/android/app/src/main/kotlin/build/oore/admin/DeliverySlots.kt:57:18 Type mismatch: inferred type is String but Instant was expected

FAILURE: Build failed with an exception.

* What went wrong:
Execution failed for task ':app:compileDebugKotlin'.
> A failure occurred while executing org.jetbrains.kotlin.compilerRunner.GradleCompilerRunnerWithWorkers$GradleKotlinCompilerWorkAction
   > Compilation error. See log for more details

* Try:
> Run with --stacktrace option to get the stack trace.

BUILD FAILED in 3m 52s
319 actionable tasks: 247 executed, 72 up-to-date
Build failed: flutter build apk exited with code 2`),
} satisfies Record<string, Array<BuildLogChunk>>
