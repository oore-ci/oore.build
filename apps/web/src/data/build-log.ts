// A build's log. A finished build's log is one cached answer; a build that
// is still going is followed line by line, by stream when the daemon offers
// one and by asking every few seconds when it does not.
import type { OoreClient } from '@oore/client/client'
import { streamBuildLogEvents } from '@oore/client/logs'
import type { BuildLogChunk, BuildLogsResponse } from '@oore/client/models'
import { getBuildLogs } from '@oore/client/operations'
import { getBuildLogsOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createEffect, createMemo, createSignal, untrack } from 'solid-js'
import { scoped, when } from './cache'
import { client } from './client'
import { createLogFrameBatcher, mergeBuildLogChunks } from './log-merge'
import { session } from './session'

const POLL_MS = 2500
/** Lines read again on each poll, in case some were stored out of order. */
const POLL_BACKFILL = 50
const PAGE = 5000

/** Every line of a build's log, a page at a time. */
async function wholeLog(
  api: OoreClient,
  buildId: string,
  signal: AbortSignal,
): Promise<BuildLogsResponse> {
  const logs: Array<BuildLogChunk> = []
  let after = -1
  for (;;) {
    signal.throwIfAborted()
    const page = await getBuildLogs({
      client: api,
      path: { build_id: buildId },
      query: { after_sequence: after >= 0 ? after : undefined, limit: PAGE },
      signal,
    })
    logs.push(...page.logs)
    after = page.logs.at(-1)?.sequence ?? after
    if (page.logs.length < PAGE) return { logs, total: page.total }
  }
}

interface Following {
  onLines: (lines: Array<BuildLogChunk>) => void
  /** The build said it is done; its last lines have been asked for. */
  onDone: () => void
}

/** Follows a running build's log until `stop` is called or the build ends. */
function follow(api: OoreClient, buildId: string, to: Following): () => void {
  const abort = new AbortController()
  const bySequence = new Map<number, BuildLogChunk>()
  let ordered: Array<BuildLogChunk> = []
  let last = -1
  let timer: ReturnType<typeof setInterval> | undefined
  let asking = false

  const add = (chunks: Array<BuildLogChunk>) => {
    if (abort.signal.aborted || chunks.length === 0) return
    const merged = mergeBuildLogChunks(ordered, bySequence, chunks)
    if (!merged.changed) return
    ordered = merged.logs
    last = merged.lastSequence
    to.onLines(ordered)
  }
  // Pages until caught up, so a verbose log never falls behind.
  const ask = async () => {
    if (asking) return
    asking = true
    try {
      let after = Math.max(-1, last - POLL_BACKFILL)
      for (;;) {
        const page = await getBuildLogs({
          client: api,
          path: { build_id: buildId },
          query: {
            after_sequence: after >= 0 ? after : undefined,
            limit: PAGE,
          },
          signal: abort.signal,
        })
        add(page.logs)
        if (page.logs.length < PAGE) break
        after = page.logs.at(-1)?.sequence ?? after
      }
    } catch {
      // The next poll asks again.
    } finally {
      asking = false
    }
  }
  const stopPolling = () => {
    clearInterval(timer)
    timer = undefined
  }
  const batch = createLogFrameBatcher(add)

  // What exists already is read while the stream connects.
  void ask()
  void (async () => {
    try {
      for await (const event of streamBuildLogEvents({
        client: api,
        path: { build_id: buildId },
        signal: abort.signal,
      })) {
        if (abort.signal.aborted) return
        stopPolling()
        if (event.type === 'log') batch.enqueue(event.chunk)
        if (event.type === 'done') {
          batch.flush()
          await ask()
          to.onDone()
          return
        }
      }
    } catch {
      // No stream: asking on a timer is the supported way without one.
    }
    if (abort.signal.aborted || timer) return
    timer = setInterval(() => void ask(), POLL_MS)
  })()

  return () => {
    abort.abort()
    batch.cancel()
    stopPolling()
  }
}

export interface BuildLog {
  /** Every line so far, in order, step markers included. */
  lines: () => Array<BuildLogChunk>
  /** The finished log is still on its way. */
  loading: () => boolean
  /** The finished log could not be read. */
  failed: () => boolean
  retry: () => void
}

/**
 * The log of the build `buildId`. `going` says whether the build can still
 * write to it; `onDone` runs when the daemon says the build has ended.
 */
export function useBuildLog(
  buildId: () => string,
  going: () => boolean,
  onDone: () => void,
): BuildLog {
  const [followed, setFollowed] = createSignal<{
    of: string
    lines: Array<BuildLogChunk>
  }>(() => ({ of: buildId(), lines: [] }))

  // The build's page refreshes every few seconds; only another build, another
  // session, or this one ending, should start or stop the following.
  const followedId = createMemo(
    () => {
      const { instance, token } = session()
      return going() && token
        ? { id: buildId(), baseUrl: instance.baseUrl, token }
        : undefined
    },
    {
      equals: (a, b) =>
        a?.id === b?.id && a?.baseUrl === b?.baseUrl && a?.token === b?.token,
    },
  )
  createEffect(followedId, (next) => {
    if (!next) return undefined
    return follow(untrack(client), next.id, {
      onLines: (lines) => setFollowed({ of: next.id, lines }),
      onDone,
    })
  })

  const whole = useQuery(() => {
    const api = client()
    const id = buildId()
    const options = when(
      scoped(getBuildLogsOptions({ client: api, path: { build_id: id } })),
      !going(),
    )
    return {
      enabled: options.enabled,
      queryKey: options.queryKey,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        wholeLog(api, id, signal),
    }
  })

  return {
    lines: () => {
      if (!going() && whole.isSuccess) return whole.data.logs
      const live = followed()
      return live.of === buildId() ? live.lines : []
    },
    loading: () => !going() && whole.isPending,
    failed: () => !going() && whole.isError,
    retry: () => void whole.refetch(),
  }
}
