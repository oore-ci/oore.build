// Fixed content for the parts the kit screen cannot yet fill from the API.
import type { LogLine, Step } from '../kit'

const SECOND = 1000

export const sampleSteps: Array<Step> = [
  { id: 'clone', title: 'Clone', state: 'ok', start: 0, duration: 9 * SECOND },
  {
    id: 'deps',
    title: 'Install dependencies',
    state: 'ok',
    start: 9 * SECOND,
    duration: 41 * SECOND,
  },
  {
    id: 'test',
    title: 'Test',
    state: 'ok',
    start: 50 * SECOND,
    duration: 68 * SECOND,
  },
  {
    id: 'build',
    title: 'Build Android',
    state: 'bad',
    start: 118 * SECOND,
    duration: 96 * SECOND,
    parts: [
      {
        id: 'build-gradle',
        title: 'assembleRelease',
        state: 'bad',
        start: 118 * SECOND,
        duration: 96 * SECOND,
      },
    ],
  },
  {
    id: 'publish',
    title: 'Publish to Play',
    state: 'skip',
    start: 214 * SECOND,
    duration: 0,
  },
]

const text = [
  '$ flutter build appbundle --release',
  'Running Gradle task bundleRelease...',
  'Resolving dependencies for :app',
  'Downloading kotlin-stdlib-2.2.0.jar',
  'Compiling 214 Kotlin sources',
  'Compiling 38 Java sources',
  'Merging resources for release',
  'Processing manifest for release',
  'Linking native libraries arm64-v8a',
  'Linking native libraries armeabi-v7a',
  'Shrinking with R8',
  'R8: 18 422 classes kept, 9 311 removed',
  'Packaging bundle',
  'Signing with the pipeline keystore',
  'Verifying signature',
  'Checking bundle size against the budget',
  'e: lib/payments/receipt.kt:88:17 Unresolved reference: shareSheet',
  'FAILURE: Build failed with an exception.',
  "Execution failed for task ':app:compileReleaseKotlin'.",
  'BUILD FAILED in 1m 36s',
]

const FIRST_ERROR = 16

export const sampleLines: Array<LogLine> = text.map((line, index) => ({
  n: index + 1,
  at: `10:42:${String(index * 2 + 10).padStart(2, '0')}`,
  text: line,
  kind: index >= FIRST_ERROR ? 'err' : line.startsWith('$') ? 'cmd' : undefined,
}))
