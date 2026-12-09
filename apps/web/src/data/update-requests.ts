// The requests behind updating Oore. The web app's launcher answers on this
// page's own origin; the backend answers through the daemon's API.
import {
  getRuntimeUpdateStatus,
  readyz,
  startRuntimeUpdate,
} from '@oore/client/operations'
import { untrack } from 'solid-js'
import * as v from 'valibot'
import { client } from './client'
import { session } from './session'
import {
  backendRunsRelease,
  compareReleaseVersions,
  normalizeVersion,
  type CoordinatedUpdatePlan,
} from './update-plan'
import {
  healthSchema,
  refusedSchema,
  releaseSchema,
  startedSchema,
  type Health,
  type Release,
  type UpdateStep,
} from './updates'

const POLL_MS = 3000
// The backend's supervisor drains running builds before it restarts.
const BACKEND_WAIT_MS = 30 * 60_000
const WEB_WAIT_MS = 10 * 60_000

/** The web app's launcher, or `null` where none serves this page. */
export async function webHealth(signal?: AbortSignal): Promise<Health | null> {
  try {
    const response = await fetch('/__oore_web_healthz', {
      cache: 'no-store',
      signal,
    })
    if (!response.ok) return null
    const said = v.safeParse(healthSchema, await response.json())
    return said.success ? said.output : null
  } catch {
    return null
  }
}

/** Asks the launcher and reads its answer as `schema` describes it. */
async function launcher<Schema extends v.GenericSchema>(
  schema: Schema,
  method: 'GET' | 'POST',
  search: URLSearchParams | undefined,
  signal?: AbortSignal,
): Promise<v.InferOutput<Schema>> {
  const query = search?.size ? `?${search}` : ''
  const response = await fetch(`/__oore_web_update${query}`, {
    method,
    // Asked from inside a query, where a tracked read would be lost.
    headers: {
      Authorization: `Bearer ${untrack(() => session().token) ?? ''}`,
    },
    cache: 'no-store',
    signal,
  })
  const body: unknown = await response.json().catch(() => null)
  if (response.ok) return v.parse(schema, body)
  const refused = v.safeParse(refusedSchema, body)
  throw new Error(
    (refused.success ? refused.output.error : undefined) ??
      `The web app refused that (${response.status})`,
  )
}

/** A release check by the launcher: for itself, or for the backend named. */
export async function releaseCheck(
  search: URLSearchParams | undefined,
  signal?: AbortSignal,
): Promise<Release | null> {
  try {
    return await launcher(releaseSchema, 'GET', search, signal)
  } catch {
    return null
  }
}

/** Starts the web app's own update, to `version` when one is named. */
export async function startWebUpdate(
  channel: string | null | undefined,
  version?: string,
): Promise<void> {
  const search = new URLSearchParams()
  if (channel) search.set('channel', channel)
  if (version) search.set('version', version)
  await launcher(startedSchema, 'POST', search)
}

export async function startBackendUpdate(): Promise<void> {
  await startRuntimeUpdate({ client: client() })
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** Asks until `landed` says yes. A thrown error ends the wait. */
async function until(
  landed: () => Promise<boolean>,
  waitMs: number,
  late: string,
): Promise<void> {
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    if (await landed()) return
    await pause(POLL_MS)
  }
  throw new Error(late)
}

/**
 * Waits for the backend to come back on `target` or newer and resolves the
 * release it runs: its updater installs the newest release, which can be
 * newer than `target` when one was published meanwhile.
 */
async function backendOn(target: string): Promise<string> {
  let running = target
  await until(
    async () => {
      const status = await getRuntimeUpdateStatus({ client: client() }).catch(
        () => null,
      )
      if (status?.phase === 'failed') {
        throw new Error(status.error || 'The backend update failed')
      }
      if (status?.phase !== 'idle') return false
      const ready = await readyz({ client: client() }).catch(() => null)
      if (!ready?.ok) return false
      const version = normalizeVersion(ready.version)
      if (
        !version ||
        compareReleaseVersions(version, target) < 0 ||
        !backendRunsRelease(ready, version)
      ) {
        throw new Error(
          `The backend came back on ${version || 'an unknown version'}, not ${target}`,
        )
      }
      running = version
      return true
    },
    BACKEND_WAIT_MS,
    `The backend did not come back on ${target} in time`,
  )
  return running
}

async function webOn(target: string): Promise<void> {
  await until(
    async () => {
      const status = await releaseCheck(undefined)
      if (status?.phase === 'failed') {
        throw new Error(status.error || 'The web app update failed')
      }
      if (status?.phase !== 'idle') return false
      const installed = normalizeVersion(status.version)
      if (installed !== target) {
        throw new Error(`The web app came back on ${installed}, not ${target}`)
      }
      return true
    },
    WEB_WAIT_MS,
    `The web app did not restart on ${target} in time`,
  )
}

/**
 * Updates the backend, then the web app to the release the backend landed
 * on, then loads the new web app. Backend first: the page's client must
 * never be newer than the API it talks to. Resolves the version when only
 * the backend moved; otherwise the page reloads.
 */
export async function updateOore(
  plan: Extract<CoordinatedUpdatePlan, { kind: 'ready' }>,
  web: { version: string; channel: string | null | undefined },
  say: (step: UpdateStep, target: string) => void,
): Promise<string> {
  let target = plan.target
  if (plan.backend) {
    say('backend', target)
    await startBackendUpdate()
    target = await backendOn(target)
  }
  if (
    plan.frontend ||
    compareReleaseVersions(normalizeVersion(web.version), target) < 0
  ) {
    say('frontend', target)
    // Pinned: a release published meanwhile must not pass the backend.
    await startWebUpdate(web.channel, target)
    await webOn(target)
    say('reloading', target)
    location.reload()
  }
  return target
}
