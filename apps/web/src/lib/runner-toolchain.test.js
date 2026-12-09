import { expect, test } from 'bun:test'
import {
  checksFor,
  isMacRunner,
  platformReadiness,
  runnerHostLabel,
  runnerPlatformState,
} from '@/lib/runner-toolchain'

const git = { id: 'git', label: 'Git', platforms: [], status: 'ok' }
const sdk = {
  id: 'android_sdk',
  label: 'Android SDK',
  platforms: ['android'],
  status: 'ok',
}
const xcode = {
  id: 'xcode',
  label: 'Xcode',
  platforms: ['ios', 'macos'],
  status: 'missing',
  fix: 'Install Xcode',
}
const runner = (name, toolchain, status = 'online') => ({
  id: name,
  name,
  status,
  toolchain,
})

test('a runner is judged on the checks its platform needs', () => {
  const mac = runner('mac', [git, sdk, xcode])
  expect(checksFor(mac, 'android').map((check) => check.id)).toEqual([
    'git',
    'android_sdk',
  ])
  expect(runnerPlatformState(mac, 'android')).toBe('ready')
  expect(runnerPlatformState(mac, 'ios')).toBe('missing')
  expect(runnerPlatformState(runner('old', []), 'ios')).toBe('unknown')
})

test('any online runner that can build a platform makes it ready', () => {
  const missing = runner('a', [git, xcode])
  const ready = runner('b', [git, { ...xcode, status: 'ok' }])
  expect(platformReadiness([missing, ready], 'ios')).toMatchObject({
    state: 'ready',
    runner: { name: 'b' },
  })
  expect(platformReadiness([missing], 'ios')).toMatchObject({
    state: 'missing',
    problems: [{ id: 'xcode' }],
  })
  expect(platformReadiness([runner('c', [git], 'offline')], 'ios')).toEqual({
    state: 'offline',
  })
  expect(platformReadiness([runner('d', [])], 'ios')).toEqual({
    state: 'unknown',
  })
})

test('a runner says which operating system it runs', () => {
  const linux = {
    capabilities: {
      os: 'linux',
      os_version: '24.04',
      os_name: 'Ubuntu 24.04.1 LTS',
      arch: 'x86_64',
    },
  }
  const mac = {
    capabilities: { os: 'macos', os_version: '15.3', arch: 'aarch64' },
  }
  expect(runnerHostLabel(linux)).toBe('Ubuntu 24.04.1 LTS · x86_64')
  expect(runnerHostLabel(mac)).toBe('macOS 15.3 · arm64')
  expect(runnerHostLabel({ capabilities: {} })).toBeUndefined()
  expect(isMacRunner(linux)).toBe(false)
  expect(isMacRunner(mac)).toBe(true)
  // Runners from before OS reporting are all Macs.
  expect(isMacRunner({ capabilities: {} })).toBe(true)
})
