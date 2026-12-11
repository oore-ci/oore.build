// What is running and what is out: the answers the Updates page and the
// "needs you" list read. Owners only; the launcher refuses anyone else.
import {
  getRuntimeUpdatePreflightOptions,
  getRuntimeUpdateStatusOptions,
  healthzOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo } from 'solid-js'
import { cache, scoped, spared } from './cache'
import { queryHasTag } from './live-events'
import { client } from './client'
import { session } from './session'
import { releaseCheck, webHealth } from './update-requests'
import { busy, type Health } from './updates'

const HEALTH_MS = 60_000
const RELEASE_MS = 5 * 60_000
const BUSY_MS = 2000

/** What each half of Oore says it runs. */
export function useRunning() {
  const web = useQuery(() => ({
    queryKey: ['web-health'],
    queryFn: ({ signal }: { signal: AbortSignal }) => webHealth(signal),
    refetchInterval: HEALTH_MS,
  }))
  const backend = useQuery(() => ({
    ...spared(scoped(healthzOptions({ client: client() }))),
    refetchInterval: HEALTH_MS,
  }))
  return { web, backend }
}

/**
 * The release checks and the update under way. Mount it once both halves
 * have said what they run: the checks are keyed by those versions, so they
 * run again as soon as either half of an update lands.
 */
export function useReleases(running: {
  web: () => Health | undefined
  backend: () => Health | undefined
}) {
  const instance = createMemo(() => session().instance.id)
  const versions = createMemo(
    () => ({
      web: running.web()?.version ?? null,
      backend: running.backend()?.version ?? null,
      channel: running.backend()?.channel ?? null,
      repo: running.backend()?.github_repo ?? null,
    }),
    {
      equals: (a, b) =>
        a.web === b.web &&
        a.backend === b.backend &&
        a.channel === b.channel &&
        a.repo === b.repo,
    },
  )
  // The web app follows the backend's channel.
  const web = useQuery(() => {
    const now = versions()
    return {
      queryKey: [
        instance(),
        'release',
        'web',
        now.channel,
        now.web,
        now.backend,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        releaseCheck(
          now.channel
            ? new URLSearchParams({ channel: now.channel })
            : undefined,
          signal,
        ),
      refetchInterval: (query: {
        state: { data?: { phase: string } | null }
      }) => (busy(query.state.data?.phase) ? BUSY_MS : RELEASE_MS),
    }
  })
  const backend = useQuery(() => {
    const now = versions()
    return {
      queryKey: [instance(), 'release', 'backend', now.backend, now.channel],
      enabled: Boolean(now.backend && now.channel && now.repo),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        releaseCheck(
          new URLSearchParams({
            current: now.backend!,
            channel: now.channel!,
            repo: now.repo!,
          }),
          signal,
        ),
      refetchInterval: RELEASE_MS,
    }
  })
  const status = useQuery(() => ({
    ...spared(scoped(getRuntimeUpdateStatusOptions({ client: client() }))),
    refetchInterval: (query: { state: { data?: { phase: string } | null } }) =>
      busy(query.state.data?.phase) ? BUSY_MS : false,
  }))
  const preflight = useQuery(() =>
    spared(scoped(getRuntimeUpdatePreflightOptions({ client: client() }))),
  )
  return { web, backend, status, preflight }
}

const DAEMON = new Set(['Health', 'System'])

/** Asks again what runs and what is out. Resolves when it is known. */
export function askRunningAgain(): Promise<void> {
  return cache.invalidateQueries({
    predicate: (query) =>
      query.queryKey[0] === 'web-health' ||
      query.queryKey[1] === 'release' ||
      queryHasTag(query, DAEMON),
  })
}
