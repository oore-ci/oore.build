// Updating Oore, in words: what the web app's launcher answers, what
// changed between two releases, and the one line the page leads with.
import type { RuntimeUpdateCheck } from '@oore/client/models'
import * as v from 'valibot'
import type { CoordinatedUpdatePlan } from './update-plan'

/** What `/__oore_web_healthz` and the daemon's `/healthz` both answer. */
export const healthSchema = v.object({
  version: v.optional(v.string()),
  package_version: v.optional(v.string()),
  channel: v.nullish(v.string()),
  github_repo: v.nullish(v.string()),
})
export type Health = v.InferOutput<typeof healthSchema>

const releaseEntry = v.object({
  version: v.string(),
  release_name: v.string(),
  release_notes: v.string(),
  release_url: v.string(),
})
export type ReleaseEntry = v.InferOutput<typeof releaseEntry>

const phase = v.picklist(['idle', 'updating', 'restarting', 'failed'])

/** What `/__oore_web_update` answers: a release check and an update's phase. */
export const releaseSchema = v.object({
  phase,
  managed_service: v.boolean(),
  error: v.nullish(v.string()),
  version: v.string(),
  latest_version: v.string(),
  update_available: v.boolean(),
  release_name: v.optional(v.string(), ''),
  release_notes: v.optional(v.string(), ''),
  release_url: v.optional(v.string(), ''),
  changelog_url: v.optional(v.string(), ''),
  /** Every release after `version`, newest first, when the history was read. */
  releases: v.optional(v.array(releaseEntry)),
  managed_service_reason: v.nullish(v.string()),
  log_path: v.nullish(v.string()),
})
export type Release = v.InferOutput<typeof releaseSchema>

export const startedSchema = v.object({ phase })

export const refusedSchema = v.object({ error: v.optional(v.string()) })

export function busy(phaseNow: string | undefined): boolean {
  return phaseNow === 'updating' || phaseNow === 'restarting'
}

export interface Change {
  id: string
  text: string
  version: string
  href: string
}

const MOST_CHANGES = 12

/**
 * The changes between the installed release and the newest, newest first:
 * one per bullet of the release notes. A release without bullets is one
 * line of its own.
 */
export function changes(release: Release | undefined): Array<Change> {
  if (!release?.update_available) return []
  const entries: Array<ReleaseEntry> = release.releases?.length
    ? release.releases
    : [
        {
          version: release.latest_version,
          release_name: release.release_name,
          release_notes: release.release_notes,
          release_url: release.release_url,
        },
      ]
  return entries
    .flatMap((entry) => {
      const bullets = entry.release_notes
        .split('\n')
        .map((line) => /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim())
        .filter((text) => text !== undefined)
      const lines = bullets.length > 0 ? bullets : [entry.release_name]
      return lines.map((text, index) => ({
        id: `${entry.version}-${index}`,
        text,
        version: entry.version,
        href: entry.release_url,
      }))
    })
    .slice(0, MOST_CHANGES)
}

/** The checks that stand in the way, failures first. */
export function standing(
  checks: ReadonlyArray<RuntimeUpdateCheck> | undefined,
): Array<RuntimeUpdateCheck> {
  return (checks ?? [])
    .filter((check) => check.status !== 'pass')
    .sort((a, b) => Number(b.status === 'fail') - Number(a.status === 'fail'))
}

/** The first command a check's fix names between backticks. */
export function fixCommand(check: Pick<RuntimeUpdateCheck, 'fix'>) {
  return /`([^`]+)`/.exec(check.fix ?? '')?.[1]
}

/** A check's detail and fix as plain words. */
export function checkLine(check: Pick<RuntimeUpdateCheck, 'detail' | 'fix'>) {
  const fix = fixCommand(check) ? undefined : check.fix
  return [check.detail, fix].filter(Boolean).join(' · ').replaceAll('`', '')
}

export type UpdateStep = 'backend' | 'frontend' | 'reloading'

export function stepLine(step: UpdateStep, target: string): string {
  if (step === 'backend') return `Updating the backend to ${target}`
  if (step === 'frontend') return `Updating the web app to ${target}`
  return 'Reloading'
}

/** Whether the plan's reason is good news or something in the way. */
export function upToDate(plan: CoordinatedUpdatePlan): boolean {
  return plan.kind === 'unavailable' && plan.reason === 'Up to date'
}

/** "0.1.54-alpha.4 · alpha", for a part of Oore that said its version. */
export function versionLine(health: Health | undefined): string | undefined {
  if (!health?.version) return undefined
  return health.channel
    ? `${health.version} · ${health.channel}`
    : health.version
}
