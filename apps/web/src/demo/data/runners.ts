import { RUNNER_IDS, USER_IDS, ago } from '../seed'
import type { Runner } from '@oore/client/models'

const GIB = 1024 * 1024 * 1024
const MAX_CACHE = 53687091200

type ToolCheck = NonNullable<Runner['toolchain']>[number]
type Platform = NonNullable<ToolCheck['platforms']>[number]
const TOOL_STATUS = new Map<string, ToolCheck['status']>([
  ['ok', 'ok'],
  ['missing', 'missing'],
  ['warning', 'warning'],
])
const PLATS = new Map<string, Platform>([
  ['android', 'android'],
  ['ios', 'ios'],
  ['macos', 'macos'],
])

const tools = (spec: string): Array<ToolCheck> =>
  spec
    .trim()
    .split('\n')
    .map((line) => {
      const [id, label, plats, rawStatus = 'ok', detail, fix] = line.split('|')
      const item: ToolCheck = {
        id,
        label,
        platforms: plats
          ? plats.split(',').flatMap((p) => {
              const v = PLATS.get(p)
              return v ? [v] : []
            })
          : [],
        status: TOOL_STATUS.get(rawStatus) ?? 'ok',
      }
      if (detail) item.detail = detail
      if (fix) item.fix = fix
      return item
    })

const BASE_MAC_TOOLS = tools(`
git|Git|android,ios,macos
flutter|Flutter|android,ios,macos
java|JDK|android
android_sdk|Android SDK|android
xcode|Xcode|ios,macos`)

const caches = (total: number, measuredAgo: number, kinds = '') => ({
  total_bytes: total,
  max_bytes: MAX_CACHE,
  measured_at: ago(measuredAgo),
  evicted_bytes: 0,
  kinds: kinds
    ? kinds.split(',').map((entry) => {
        const [name, bytes] = entry.split(':')
        return { name, bytes: Number(bytes) }
      })
    : [],
})

const metrics = (spec: string) => {
  const [cpu, memUsed, memTotal, diskFree, diskTotal, cache, seen] = spec
    .split(',')
    .map(Number)
  return {
    cpu_percent: cpu,
    memory_used_bytes: memUsed * GIB,
    memory_total_bytes: memTotal * GIB,
    disk_free_bytes: diskFree * GIB,
    disk_total_bytes: diskTotal * GIB,
    cache_bytes: cache * GIB,
    collected_at: ago(seen),
  }
}

const MAC_BASE = {
  os: 'macos',
  os_version: '15.3',
  arch: 'arm64',
  xcode: '15.4',
  flutter: '3.24.3',
  android_sdk: '34',
}

export const demoRunners: Array<Runner> = [
  {
    id: RUNNER_IDS.macStudio,
    name: 'mac-studio-m2-ultra',
    status: 'online',
    capabilities: {
      ...MAC_BASE,
      chip: 'M2 Ultra',
      memory_gb: 64,
      caches: caches(
        19756849561,
        600,
        'pub:2254857830,gradle:10307921510,cocoapods:1288490188,cocoapods-specs:966367641,derived-data:4939212390',
      ),
    },
    labels: ['arm64', 'macos', 'macos-15', 'release', 'xcode-16'],
    toolchain: [
      ...BASE_MAC_TOOLS,
      ...tools(`
xcode_first_launch|Xcode first launch|ios,macos
cocoapods|CocoaPods|ios,macos`),
    ],
    custom_labels: ['release'],
    metrics: metrics('42,38,64,412,1862,96,15'),
    last_heartbeat_at: ago(15),
    registered_by: USER_IDS.owner,
    created_at: ago(86400 * 90),
    updated_at: ago(15),
  },
  {
    id: RUNNER_IDS.macMini,
    name: 'mac-mini-m2',
    status: 'offline',
    capabilities: {
      ...MAC_BASE,
      chip: 'M2',
      memory_gb: 16,
      caches: caches(6764573491, 7200),
    },
    labels: ['arm64', 'macos', 'macos-15', 'xcode-16'],
    toolchain: [
      ...BASE_MAC_TOOLS,
      ...tools(`
xcode_first_launch|Xcode first launch|ios,macos|missing|Xcode needs its first-launch setup before it can build.|sudo xcodebuild -runFirstLaunch
cocoapods|CocoaPods|ios,macos|warning|pod is not on the PATH. Apps with iOS plugins need it.|brew install cocoapods`),
    ],
    custom_labels: [],
    last_heartbeat_at: ago(7200),
    registered_by: USER_IDS.owner,
    created_at: ago(86400 * 60),
    updated_at: ago(7200),
  },
  {
    id: RUNNER_IDS.linuxBuilder,
    name: 'linux-android-01',
    status: 'online',
    capabilities: {
      os: 'linux',
      os_version: '24.04',
      os_name: 'Ubuntu 24.04.1 LTS',
      distro: 'ubuntu',
      arch: 'x86_64',
      caches: caches(8589934592, 900, 'pub:1610612736,gradle:6979321856'),
    },
    labels: ['linux', 'ubuntu', 'ubuntu-24', 'x86_64'],
    toolchain: tools(`
git|Git|
flutter|Flutter|
java|Java (JDK)|android
android_sdk|Android SDK|android
xcode|Xcode|ios,macos|missing|iOS and macOS apps build on a Mac.|Add a macOS runner for iOS and macOS builds.`),
    custom_labels: [],
    max_concurrent_builds: 2,
    metrics: metrics('18,11,32,301,476,8,20'),
    last_heartbeat_at: ago(20),
    registered_by: USER_IDS.owner,
    created_at: ago(86400 * 6),
    updated_at: ago(20),
  },
]
