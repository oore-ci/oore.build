// A runner in words: the machine, how busy it is, and what stops it from
// building. The daemon passes on what the runner reports about itself.
import type {
  ListRunnersResponse,
  Runner,
  RunnerToolchainCheck,
} from '@oore/client/models'
import * as v from 'valibot'
import { fileSize } from './files'
import { ago } from './time'

const reported = v.object({
  os: v.optional(v.string()),
  os_name: v.optional(v.string()),
  os_version: v.optional(v.string()),
  chip: v.optional(v.string()),
  arch: v.optional(v.string()),
  memory_gb: v.optional(v.number()),
  version: v.optional(v.string()),
  caches: v.optional(v.object({ total_bytes: v.number() })),
})

function about(runner: Pick<Runner, 'capabilities'>) {
  const parsed = v.safeParse(reported, runner.capabilities)
  return parsed.success ? parsed.output : {}
}

const MAC_ONLY = new Set(['ios', 'macos'])

function isMac(runner: Pick<Runner, 'capabilities'>): boolean {
  const os = about(runner).os
  return os === undefined || os === 'macos'
}

/** "M2 Ultra · macOS 15.3 · 64 GB", from what the runner reported. */
export function machine(runner: Pick<Runner, 'capabilities'>): string {
  const told = about(runner)
  const system =
    told.os_name ??
    (told.os === 'macos' && told.os_version
      ? `macOS ${told.os_version}`
      : [told.os, told.os_version].filter(Boolean).join(' '))
  return [
    told.chip ?? told.arch,
    system,
    told.memory_gb ? `${told.memory_gb} GB` : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function runnerVersion(
  runner: Pick<Runner, 'capabilities'>,
): string | undefined {
  return about(runner).version
}

export function cacheSize(
  runner: Pick<Runner, 'capabilities' | 'metrics'>,
): string | undefined {
  const bytes = about(runner).caches?.total_bytes ?? runner.metrics?.cache_bytes
  return bytes === null || bytes === undefined ? undefined : fileSize(bytes)
}

/**
 * Build tools that did not pass. A tool only a Mac can have is not a fault
 * on another machine.
 */
export function toolTroubles(
  runner: Pick<Runner, 'capabilities' | 'toolchain'>,
): Array<RunnerToolchainCheck> {
  const mac = isMac(runner)
  return (runner.toolchain ?? []).filter((check) => {
    if (check.status === 'ok') return false
    const platforms = check.platforms ?? []
    const macOnly =
      platforms.length > 0 &&
      platforms.every((platform) => MAC_ONLY.has(platform))
    return mac || !macOnly
  })
}

export function toolLine(check: RunnerToolchainCheck): string {
  return check.status === 'missing' ? `${check.label} is missing` : check.label
}

/** A fix that ends like a sentence is advice; anything else is a command. */
export function isCommand(fix: string): boolean {
  return !/[.)]$/.test(fix.trim())
}

function online(runner: Pick<Runner, 'status'>): boolean {
  return runner.status !== 'offline'
}

function freeDisk(runner: Pick<Runner, 'metrics'>): string | undefined {
  return runner.metrics
    ? `${fileSize(runner.metrics.disk_free_bytes)} free`
    : undefined
}

/** What is wrong with a runner that is up, most pressing first. */
export function runnerTrouble(runner: Runner): string | undefined {
  if (!online(runner)) return undefined
  if (runner.disk_pressure)
    return `Disk is low: ${freeDisk(runner) ?? 'check it'}`
  const missing = toolTroubles(runner).filter(
    (check) => check.status === 'missing',
  )
  if (missing.length === 0) return undefined
  return missing.length === 1
    ? toolLine(missing[0])
    : `${missing.length} build tools are missing`
}

/** How a list draws a runner. An offline runner is quiet, not broken. */
export function runnerState(
  runner: Runner,
): 'bad' | 'need' | 'ok' | 'run' | 'skip' | 'wait' {
  if (!online(runner)) return 'skip'
  if (runner.disk_pressure === 'critical') return 'bad'
  if (runnerTrouble(runner)) return 'need'
  if (runner.status === 'busy') return 'run'
  return runner.status === 'draining' ? 'wait' : 'ok'
}

/** "Building", "Offline 2h ago", "Finishing its builds". */
export function runnerStatus(runner: Runner, nowSeconds: number): string {
  switch (runner.status) {
    case 'online':
      return 'Online'
    case 'busy':
      return 'Building'
    case 'draining':
      return 'Finishing its builds'
    case 'offline':
      return runner.last_heartbeat_at
        ? `Offline, seen ${ago(nowSeconds - runner.last_heartbeat_at)}`
        : 'Never connected'
  }
}

/** "CPU 42% · Memory 59% · 412.00 GB free", while the runner is up. */
export function load(runner: Runner): string | undefined {
  const metrics = runner.metrics
  if (!metrics || !online(runner)) return undefined
  const memory =
    metrics.memory_total_bytes > 0
      ? Math.round(
          (metrics.memory_used_bytes / metrics.memory_total_bytes) * 100,
        )
      : 0
  return [
    `CPU ${Math.round(metrics.cpu_percent)}%`,
    `Memory ${memory}%`,
    freeDisk(runner),
  ]
    .filter(Boolean)
    .join(' · ')
}

function builds(count: number): string {
  return count === 1 ? '1 build' : `${count} builds`
}

/** The whole fleet in a line: "2 of 3 online · 4 builds waiting". */
export function fleet(listed: ListRunnersResponse): string {
  const waiting = listed.queued_total ?? 0
  return [
    `${listed.online_total} of ${listed.total} online`,
    waiting > 0 ? `${builds(waiting)} waiting` : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Builds no online runner can take, because of the labels they ask for. */
export function unmatched(listed: ListRunnersResponse): string | undefined {
  const count = listed.unmatched_queued_total ?? 0
  if (count === 0) return undefined
  return `${builds(count)} ${count === 1 ? 'needs' : 'need'} labels no online runner has`
}

/** Labels as typed in a field: "release, gpu". */
export function labelsText(runner: Pick<Runner, 'custom_labels'>): string {
  return (runner.custom_labels ?? []).join(', ')
}

export function labelsFrom(text: string): Array<string> {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((label) => label.trim())
        .filter(Boolean),
    ),
  ]
}
