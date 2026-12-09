// A failed build's tests and its explanation, as the build page asks for
// them, and the request that has a model write one.
import { explainBuild } from '@oore/client/operations'
import {
  getBuildExplanationOptions,
  getBuildTestResultsOptions,
  getInstanceMetaOptions,
} from '@oore/client/solid-query'
import { useMutation, useQuery } from '@tanstack/solid-query'
import { untrack } from 'solid-js'
import { cache, scoped, spared } from './cache'
import { client } from './client'
import { explanationPoll } from './explanation'

const MS = 1000

/** What the build's tests said. A build that ran none answers no summary. */
export function useBuildTests(buildId: () => string, ended: () => boolean) {
  return useQuery(() => {
    const options = spared(
      scoped(
        getBuildTestResultsOptions({
          client: client(),
          path: { build_id: buildId() },
        }),
      ),
    )
    return { ...options, enabled: options.enabled && ended() }
  })
}

/**
 * The explanation of a build that stopped, or `null` when nobody asked for
 * one. Asked again while a model writes it, and for a few minutes after the
 * build ended, when one may arrive on its own.
 */
export function useExplanation(
  buildId: () => string,
  stopped: () => boolean,
  finishedAt: () => number | null | undefined,
) {
  const asked = () =>
    spared(
      scoped(
        getBuildExplanationOptions({
          client: client(),
          path: { build_id: buildId() },
        }),
      ),
    )
  const found = useQuery(() => {
    const options = asked()
    return {
      ...options,
      enabled: options.enabled && stopped(),
      refetchInterval: (query) =>
        explanationPoll(query.state.data, untrack(finishedAt), Date.now() / MS),
    }
  })
  const meta = useQuery(() =>
    spared(scoped(getInstanceMetaOptions({ client: client() }))),
  )
  const explain = useMutation(() => {
    const { queryKey } = asked()
    const path = { build_id: buildId() }
    const api = client()
    return {
      mutationFn: (again: boolean) =>
        explainBuild({ client: api, path, body: { refresh: again } }),
      onSuccess: async (explanation) => {
        // An answer still on its way must not replace the new record.
        await cache.cancelQueries({ queryKey })
        cache.setQueryData(queryKey, explanation)
      },
    }
  })
  return {
    found,
    explain,
    /** Whether the owner turned explanations on. */
    offered: () =>
      (meta.isSuccess ? meta.data : undefined)?.features.includes(
        'ai_explain',
      ) ?? false,
  }
}
