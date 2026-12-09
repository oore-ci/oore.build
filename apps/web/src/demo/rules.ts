// Rules of the daemon that the demo's answers repeat, so the demo refuses and
// names things the way a real server does.
import type {
  EnvironmentApprovers,
  RepositoryWorkflowPreview,
} from '@oore/client/models'
import * as z from 'zod'

export const SIGNING_IDENTITY_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/**
 * The discovered file a pipeline builds from, as the runner picks it: the
 * config path, then a legacy `.oore.yml` when the path is `.oore.yaml`.
 */
export function pipelineRepositoryFile(
  files: Array<RepositoryWorkflowPreview>,
  pipeline: { config_path: string },
): RepositoryWorkflowPreview | undefined {
  const path = pipeline.config_path.trim()
  const candidates = path === '.oore.yaml' ? [path, '.oore.yml'] : [path]
  for (const candidate of candidates) {
    const file = files.find((found) => found.path === candidate)
    if (file) return file
  }
  return undefined
}

/**
 * Google Play only accepts a staged rollout (a fraction of users) on
 * production and open testing; internal, closed and custom tracks release to
 * everyone at once, and the daemon refuses a staged policy for them.
 */
export function playTrackStagesRollouts(track: string): boolean {
  return ['production', 'open', 'beta'].includes(track.trim())
}

export function approversSummary(
  approvers: EnvironmentApprovers | undefined,
): string {
  const emails = (approvers?.users ?? []).map((user) => user.email)
  const role =
    approvers?.role === 'developer'
      ? 'Developers and maintainers'
      : approvers?.role === 'maintainer' || emails.length === 0
        ? 'Maintainers'
        : undefined
  return [role, ...emails].filter(Boolean).join(', ')
}

const detailsSchema = z.record(
  z.string(),
  z.union([z.string(), z.json().transform(() => null)]),
)

/**
 * The words in an audit entry's details. Details are JSON for most actions;
 * a few older actions write `name=ci, role=developer` instead.
 */
export function auditDetailTexts(
  details: string | null | undefined,
): Array<string> {
  const raw = details?.trim()
  if (!raw) return []
  try {
    const parsed = detailsSchema.safeParse(JSON.parse(raw))
    if (parsed.success) {
      return Object.values(parsed.data).flatMap((value) =>
        value ? [value] : [],
      )
    }
  } catch {
    // Not JSON: fall through to the older format.
  }
  const pairs = raw.split(/,\s*/).map((pair) => /^(\w+)=(.*)$/.exec(pair))
  const texts: Array<string> = []
  for (const pair of pairs) {
    if (!pair) return []
    texts.push(pair[2])
  }
  return texts
}
