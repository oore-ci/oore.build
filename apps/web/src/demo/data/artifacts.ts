import { BUILD_IDS, ago } from '../seed'
import type { Artifact } from '@oore/client/models'

const TYPES = new Map<string, Artifact['artifact_type']>([
  ['generic', 'generic'],
  ['aab', 'aab'],
  ['ipa', 'ipa'],
  ['apk', 'apk'],
])

const iosMeta = (
  bundle_identifier: string,
  display_name: string,
  version: string,
  build_number: string,
  effective_export_method = 'release-testing',
): Artifact['metadata'] => ({
  ios_app: { bundle_identifier, display_name, version, build_number },
  ios_signing: { bundle_ids: [bundle_identifier], effective_export_method },
})

const androidMeta = (
  version_name: string,
  version_code: string,
  extra?: Record<string, string | number>,
): Artifact['metadata'] => ({
  ...extra,
  android_app: { version_name, version_code },
})

const META = new Map<string, Artifact['metadata']>([
  ['art-device-047', { device_capture: true }],
  [
    'art-005',
    iosMeta('build.oore.fluttershop', 'Flutter Shop', '2.4.0', '141'),
  ],
  ['art-001', androidMeta('2.4.0', '141', { abi: 'armeabi-v7a', minSdk: 21 })],
  ['art-002', androidMeta('2.4.0', '141', { abi: 'arm64-v8a', minSdk: 21 })],
  ['art-003', androidMeta('2.7.0', '46', { buildType: 'debug' })],
  ['art-004', iosMeta('build.oore.fluttershop', 'Flutter Shop', '1.4.0', '84')],
  ['art-006', androidMeta('3.2.0', '132')],
  [
    'art-007',
    iosMeta('build.oore.nativepayments', 'Native Payments', '3.2.0', '132'),
  ],
  ['art-008', androidMeta('2.6.0', '146')],
  [
    'art-009',
    iosMeta('build.oore.fluttershop', 'Flutter Shop', '2.6.0', '146', 'ad-hoc'),
  ],
])

const B = BUILD_IDS
const APK = 'build/app/outputs/flutter-apk'

// buildId|id|name|type|path|size|ago|checksum
const ROWS = `
${B.deviceTestsFailed}|art-device-047|device-failure-UI-tests--Android-.png|generic|.oore/device-captures/UI-tests--Android-.png|184320|4985|7c1d9e0f2a3b
${B.failedPublish1}|art-aab-141|app-release.aab|aab|build/app/outputs/bundle/release/app-release.aab|40054374|3000|9a8b7c6d5e4f
${B.succeeded1}|art-005|FlutterShop.ipa|ipa|build/ios/ipa/FlutterShop.ipa|32505856|7020|c3d4e5f6a7b8
${B.succeeded1}|art-001|app-armeabi-v7a-release.apk|apk|${APK}/app-armeabi-v7a-release.apk|19084288|7020|a1b2c3d4e5f6
${B.succeeded1}|art-002|app-arm64-v8a-release.apk|apk|${APK}/app-arm64-v8a-release.apk|20054016|7020|b2c3d4e5f6a7
${B.succeeded2}|art-003|app-debug.apk|apk|${APK}/app-debug.apk|44695552|14160|
${B.succeeded3}|art-004|FlutterShop.ipa|ipa|build/ios/ipa/FlutterShop.ipa|32505856|28260|c3d4e5f6a7b8
${B.succeeded6}|art-006|native-payments-release.apk|apk|${APK}/app-release.apk|24117248|171540|d4e5f6a7b8c9
${B.succeeded6}|art-007|NativePayments.ipa|ipa|build/ios/ipa/NativePayments.ipa|35651584|171540|e5f6a7b8c9d0
${B.succeeded8}|art-008|flutter-shop-release.apk|apk|${APK}/app-release.apk|22649241|240|f6a7b8c9d0e1
${B.succeeded8}|art-009|FlutterShop.ipa|ipa|build/ios/ipa/FlutterShop.ipa|33240883|240|a7b8c9d0e1f2
`
  .trim()
  .split('\n')

interface DemoArtifactData {
  [buildId: string]: Array<Artifact>
}

export const demoArtifacts: DemoArtifactData = {}
for (const line of ROWS) {
  const [build_id, id, name, rawType, file_path, size, createdAgo, checksum] =
    line.split('|')
  const item: Artifact = {
    id,
    build_id,
    name,
    artifact_type: TYPES.get(rawType) ?? 'generic',
    file_path,
    file_size: Number(size),
    metadata: META.get(id) ?? {},
    state: 'available',
    created_at: ago(Number(createdAgo)),
  }
  if (checksum) item.checksum = `sha256:${checksum}...`
  ;(demoArtifacts[build_id] ??= []).push(item)
}
