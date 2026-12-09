import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { buildChanges, buildEditOf, patterns } from './pipeline-build.ts'

const pipeline = (settings) => ({
  execution_config: {
    platforms: ['android'],
    commands: { pre_build: ['flutter pub get'], build: [], post_build: [] },
    platform_commands: { android: 'flutter build apk --debug' },
    artifact_patterns: ['build/app/outputs/flutter-apk/*.apk'],
    flutter_version: '3.41.0',
    ...settings,
  },
})

test('an edit starts from the command and files the pipeline has', () => {
  assert.deepEqual(buildEditOf(pipeline({})), {
    commands: [{ platform: 'android', command: 'flutter build apk --debug' }],
    files: 'build/app/outputs/flutter-apk/*.apk',
  })
  assert.deepEqual(
    buildEditOf(
      pipeline({ platforms: ['ios', 'android', 'web'], platform_commands: {} }),
    ).commands,
    [
      { platform: 'android', command: '' },
      { platform: 'ios', command: '' },
    ],
  )
})

test('files are split on commas, but not inside braces', () => {
  assert.deepEqual(patterns(' a/*.apk, b/**/*.{aab,apk} ,, c '), [
    'a/*.apk',
    'b/**/*.{aab,apk}',
    'c',
  ])
  assert.deepEqual(patterns(''), [])
})

test('saving changes the command and files and keeps the rest', () => {
  const sent = buildChanges(pipeline({}), {
    commands: [{ platform: 'android', command: ' flutter build appbundle ' }],
    files: 'build/app/outputs/bundle/release/*.aab',
  })
  assert.deepEqual(sent, {
    execution_config: {
      platforms: ['android'],
      commands: { pre_build: ['flutter pub get'], build: [], post_build: [] },
      platform_commands: { android: 'flutter build appbundle' },
      artifact_patterns: ['build/app/outputs/bundle/release/*.aab'],
      flutter_version: '3.41.0',
    },
  })
})

test('an emptied command goes back to Oore’s own', () => {
  const sent = buildChanges(pipeline({}), {
    commands: [{ platform: 'android', command: ' ' }],
    files: 'a',
  })
  assert.equal(sent.execution_config.platform_commands.android, undefined)
})
