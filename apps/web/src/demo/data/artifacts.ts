import { BUILD_IDS, ago } from '../seed'
import type { Artifact } from '@oore/client/models'

interface DemoArtifactData {
  [buildId: string]: Array<Artifact>
}

export const demoArtifacts: DemoArtifactData = {
  [BUILD_IDS.deviceTestsFailed]: [
    {
      id: 'art-device-047',
      build_id: BUILD_IDS.deviceTestsFailed,
      name: 'device-failure-UI-tests--Android-.png',
      artifact_type: 'generic',
      file_path: '.oore/device-captures/UI-tests--Android-.png',
      file_size: 184320,
      checksum: 'sha256:7c1d9e0f2a3b...',
      metadata: { device_capture: true },
      state: 'available',
      created_at: ago(4985),
    },
  ],
  [BUILD_IDS.failedPublish1]: [
    {
      id: 'art-aab-141',
      build_id: BUILD_IDS.failedPublish1,
      name: 'app-release.aab',
      artifact_type: 'aab',
      file_path: 'build/app/outputs/bundle/release/app-release.aab',
      file_size: 40054374,
      checksum: 'sha256:9a8b7c6d5e4f...',
      metadata: {},
      state: 'available',
      created_at: ago(3000),
    },
  ],
  [BUILD_IDS.succeeded1]: [
    {
      id: 'art-005',
      build_id: BUILD_IDS.succeeded1,
      name: 'FlutterShop.ipa',
      artifact_type: 'ipa',
      file_path: 'build/ios/ipa/FlutterShop.ipa',
      file_size: 32505856,
      checksum: 'sha256:c3d4e5f6a7b8...',
      metadata: {
        ios_app: {
          bundle_identifier: 'build.oore.fluttershop',
          display_name: 'Flutter Shop',
          version: '2.4.0',
          build_number: '141',
        },
        ios_signing: {
          bundle_ids: ['build.oore.fluttershop'],
          effective_export_method: 'release-testing',
        },
      },
      state: 'available',
      created_at: ago(7020),
    },
    {
      id: 'art-001',
      build_id: BUILD_IDS.succeeded1,
      name: 'app-armeabi-v7a-release.apk',
      artifact_type: 'apk',
      file_path: 'build/app/outputs/flutter-apk/app-armeabi-v7a-release.apk',
      file_size: 19084288,
      checksum: 'sha256:a1b2c3d4e5f6...',
      metadata: {
        abi: 'armeabi-v7a',
        minSdk: 21,
        android_app: { version_name: '2.4.0', version_code: '141' },
      },
      state: 'available',
      created_at: ago(7020),
    },
    {
      id: 'art-002',
      build_id: BUILD_IDS.succeeded1,
      name: 'app-arm64-v8a-release.apk',
      artifact_type: 'apk',
      file_path: 'build/app/outputs/flutter-apk/app-arm64-v8a-release.apk',
      file_size: 20054016,
      checksum: 'sha256:b2c3d4e5f6a7...',
      metadata: {
        abi: 'arm64-v8a',
        minSdk: 21,
        android_app: { version_name: '2.4.0', version_code: '141' },
      },
      state: 'available',
      created_at: ago(7020),
    },
  ],
  [BUILD_IDS.succeeded2]: [
    {
      id: 'art-003',
      build_id: BUILD_IDS.succeeded2,
      name: 'app-debug.apk',
      artifact_type: 'apk',
      file_path: 'build/app/outputs/flutter-apk/app-debug.apk',
      file_size: 44695552,
      metadata: {
        buildType: 'debug',
        android_app: { version_name: '2.7.0', version_code: '46' },
      },
      state: 'available',
      created_at: ago(14160),
    },
  ],
  [BUILD_IDS.succeeded3]: [
    {
      id: 'art-004',
      build_id: BUILD_IDS.succeeded3,
      name: 'FlutterShop.ipa',
      artifact_type: 'ipa',
      file_path: 'build/ios/ipa/FlutterShop.ipa',
      file_size: 32505856,
      checksum: 'sha256:c3d4e5f6a7b8...',
      metadata: {
        ios_app: {
          bundle_identifier: 'build.oore.fluttershop',
          display_name: 'Flutter Shop',
          version: '1.4.0',
          build_number: '84',
        },
        ios_signing: {
          bundle_ids: ['build.oore.fluttershop'],
          effective_export_method: 'release-testing',
        },
      },
      state: 'available',
      created_at: ago(28260),
    },
  ],
  [BUILD_IDS.succeeded6]: [
    {
      id: 'art-006',
      build_id: BUILD_IDS.succeeded6,
      name: 'native-payments-release.apk',
      artifact_type: 'apk',
      file_path: 'build/app/outputs/flutter-apk/app-release.apk',
      file_size: 24117248,
      checksum: 'sha256:d4e5f6a7b8c9...',
      metadata: {
        android_app: { version_name: '3.2.0', version_code: '132' },
      },
      state: 'available',
      created_at: ago(171540),
    },
    {
      id: 'art-007',
      build_id: BUILD_IDS.succeeded6,
      name: 'NativePayments.ipa',
      artifact_type: 'ipa',
      file_path: 'build/ios/ipa/NativePayments.ipa',
      file_size: 35651584,
      checksum: 'sha256:e5f6a7b8c9d0...',
      metadata: {
        ios_app: {
          bundle_identifier: 'build.oore.nativepayments',
          display_name: 'Native Payments',
          version: '3.2.0',
          build_number: '132',
        },
        ios_signing: {
          bundle_ids: ['build.oore.nativepayments'],
          effective_export_method: 'release-testing',
        },
      },
      state: 'available',
      created_at: ago(171540),
    },
  ],
  // The newest FlutterShop build: what a tester installs first.
  [BUILD_IDS.succeeded8]: [
    {
      id: 'art-008',
      build_id: BUILD_IDS.succeeded8,
      name: 'flutter-shop-release.apk',
      artifact_type: 'apk',
      file_path: 'build/app/outputs/flutter-apk/app-release.apk',
      file_size: 22649241,
      checksum: 'sha256:f6a7b8c9d0e1...',
      metadata: {
        android_app: { version_name: '2.6.0', version_code: '146' },
      },
      state: 'available',
      created_at: ago(240),
    },
    {
      id: 'art-009',
      build_id: BUILD_IDS.succeeded8,
      name: 'FlutterShop.ipa',
      artifact_type: 'ipa',
      file_path: 'build/ios/ipa/FlutterShop.ipa',
      file_size: 33240883,
      checksum: 'sha256:a7b8c9d0e1f2...',
      metadata: {
        ios_app: {
          bundle_identifier: 'build.oore.fluttershop',
          display_name: 'Flutter Shop',
          version: '2.6.0',
          build_number: '146',
        },
        ios_signing: {
          bundle_ids: ['build.oore.fluttershop'],
          effective_export_method: 'ad-hoc',
        },
      },
      state: 'available',
      created_at: ago(240),
    },
  ],
}
