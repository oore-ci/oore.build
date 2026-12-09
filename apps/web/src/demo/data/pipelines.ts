import { PIPELINE_IDS, PROJECT_IDS, ago } from '../seed'
import type { Pipeline } from '@oore/client/models'

export const demoPipelines: Array<Pipeline> = [
  {
    id: PIPELINE_IDS.shopAndroid,
    project_id: PROJECT_IDS.flutterShop,
    name: 'Android Release',
    config_path: '.oore/android-release.yaml',
    config_path_explicit: true,
    execution_config: {
      platforms: ['android'],
      flutter_version: '3.24.3',
      runs_on: ['macos', 'release'],
      commands: {
        pre_build: ['flutter pub get', 'flutter analyze --no-fatal-infos'],
        build: ['flutter build apk --release'],
        post_build: ['flutter test --coverage'],
      },
      platform_build_args: { android: ['--split-per-abi'], ios: [], macos: [] },
      artifact_patterns: ['build/app/outputs/flutter-apk/*.apk'],
    },
    trigger_config: {
      events: ['push', 'pull_request'],
      branches: ['main', 'release/*'],
    },
    concurrency: { cancel_previous: true, max_concurrent: 2 },
    timeout_minutes: 60,
    approval: { required: false, events: [] },
    size_budget: {
      mode: 'fail',
      rules: [
        {
          kind: 'apk',
          max_increase_bytes: 1024 * 1024,
          max_increase_percent: 5,
        },
        { kind: 'aab', max_bytes: 30 * 1024 * 1024 },
      ],
    },
    enabled: true,
    created_at: ago(86400 * 55),
    updated_at: ago(86400 * 3),
  },
  {
    id: PIPELINE_IDS.shopIos,
    project_id: PROJECT_IDS.flutterShop,
    name: 'iOS Release',
    config_path: '.oore/ios-release.yaml',
    config_path_explicit: true,
    // The file is only on develop so far; see `repositoryWorkflowBranches`.
    workflow: 'testflight',
    execution_config: {
      platforms: ['ios'],
      flutter_version: '3.24.3',
      commands: {
        pre_build: ['flutter pub get'],
        build: [
          'flutter build ipa --release --export-options-plist=ios/ExportOptions.plist',
        ],
        post_build: [],
      },
      artifact_patterns: ['build/ios/ipa/*.ipa'],
      isolation: 'vm',
      runs_on: ['macos', 'xcode-16'],
    },
    trigger_config: {
      events: ['push', 'tag_push'],
      branches: ['main'],
      tags: ['v*'],
      paths_ignore: ['docs/**', '*.md'],
      schedules: [{ cron: '0 2 * * 1-5', branch: 'main' }],
    },
    concurrency: { cancel_previous: false, max_concurrent: 1 },
    timeout_minutes: 90,
    approval: { required: true, events: ['tag_push'] },
    size_budget: { mode: 'warn', rules: [] },
    enabled: true,
    created_at: ago(86400 * 50),
    updated_at: ago(86400 * 5),
  },
  {
    id: PIPELINE_IDS.adminAndroid,
    project_id: PROJECT_IDS.internalAdmin,
    name: 'Debug Build',
    // No file in the repository: every setting is set on the pipeline.
    config_path: '.oore.yaml',
    config_path_explicit: false,
    execution_config: {
      platforms: ['android'],
      flutter_version: '3.24.3',
      runs_on: ['linux'],
      commands: {
        pre_build: ['flutter pub get'],
        build: ['flutter build apk --debug'],
        post_build: [],
      },
      artifact_patterns: ['build/app/outputs/flutter-apk/app-debug.apk'],
    },
    trigger_config: {
      events: ['push'],
      branches: ['develop', 'feature/*'],
    },
    concurrency: { cancel_previous: true },
    timeout_minutes: 30,
    approval: { required: false, events: [] },
    size_budget: { mode: 'warn', rules: [] },
    enabled: true,
    created_at: ago(86400 * 40),
    updated_at: ago(86400 * 1),
  },
  {
    id: PIPELINE_IDS.paymentsAll,
    project_id: PROJECT_IDS.nativePayments,
    name: 'Multi-platform Release',
    config_path: '.oore/release.yaml',
    config_path_explicit: true,
    execution_config: {
      platforms: ['android', 'ios'],
      flutter_version: '3.24.3',
      commands: {
        pre_build: ['flutter pub get', 'flutter analyze'],
        build: [],
        post_build: ['flutter test'],
      },
      platform_commands: {
        android: 'flutter build apk --release',
        ios: 'flutter build ipa --release',
      },
      env: [{ key: 'PAYMENT_ENV', value: 'production' }],
      artifact_patterns: [
        'build/app/outputs/flutter-apk/*.apk',
        'build/ios/ipa/*.ipa',
      ],
    },
    trigger_config: {
      events: ['push'],
      branches: ['main'],
    },
    concurrency: { cancel_previous: false, max_concurrent: 1 },
    timeout_minutes: 60,
    approval: { required: false, events: [] },
    size_budget: { mode: 'warn', rules: [] },
    // .oore/release.yaml defines adhoc and release and no default is set:
    // each run picks one, and webhooks start every workflow whose `on`
    // matches.
    enabled: true,
    created_at: ago(86400 * 18),
    updated_at: ago(86400 * 2),
  },
]
