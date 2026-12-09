import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isOoreApiError } from '@oore/client/client'
import type {
  AiSettings,
  AiSettingsTestResponse,
  BuildExplanation,
  UpdateAiSettingsRequest,
} from '@oore/client/models'
import {
  explainBuild,
  getBuildExplanation,
  testAiSettings,
  updateAiSettings,
} from '@oore/client/operations'
import {
  getAiSettingsOptions,
  getAiSettingsQueryKey,
  getBuildExplanationQueryKey,
  getInstanceMetaOptions,
  getInstanceMetaQueryKey,
} from '@oore/client/react-query'
import { useApiContext } from '@/hooks/use-api-context'
import {
  scopeOoreQueryKey,
  scopeOoreQueryOptions,
} from '@/lib/api-client/client'

/** Whether the owner turned on AI explanations of failed builds. */
export function useAiExplainEnabled() {
  const { baseUrl, client, instanceId, token } = useApiContext()
  const query = useQuery({
    ...scopeOoreQueryOptions(instanceId, getInstanceMetaOptions({ client })),
    enabled: !!baseUrl && !!token,
    staleTime: 60_000,
  })
  return query.data?.features.includes('ai_explain') ?? false
}

function explanationKey(
  instanceId: string,
  client: ReturnType<typeof useApiContext>['client'],
  buildId: string,
) {
  return scopeOoreQueryKey(
    instanceId,
    getBuildExplanationQueryKey({ client, path: { build_id: buildId } }),
  )
}

/** How long after a build ends an automatic explanation may still appear. */
const AUTO_WAIT_SECS = 180

/**
 * The AI explanation of a failed build, or null when nobody asked for one.
 * Polls while the model is writing it, and for a few minutes after the
 * build ended (`finishedAt`), when automatic explanations may arrive.
 */
export function useBuildExplanation(
  buildId: string,
  enabled: boolean,
  finishedAt?: number | null,
) {
  const { baseUrl, client, instanceId, token } = useApiContext()
  return useQuery({
    queryKey: explanationKey(instanceId, client, buildId),
    queryFn: async (): Promise<BuildExplanation | null> => {
      try {
        return await getBuildExplanation({
          client,
          path: { build_id: buildId },
        })
      } catch (error) {
        if (isOoreApiError(error) && error.status === 404) return null
        throw error
      }
    },
    enabled: !!baseUrl && !!token && enabled,
    refetchInterval: (query) => {
      const data = query.state.data
      if (data?.status === 'pending') return 2000
      const recent =
        finishedAt != null && Date.now() / 1000 - finishedAt < AUTO_WAIT_SECS
      return data === null && recent ? 5000 : false
    },
  })
}

/** Ask the model to explain a failed build, or to write a new explanation. */
export function useExplainBuild(buildId: string) {
  const queryClient = useQueryClient()
  const { client, instanceId } = useApiContext()
  return useMutation({
    mutationFn: (refresh: boolean): Promise<BuildExplanation> =>
      explainBuild({
        client,
        path: { build_id: buildId },
        body: { refresh },
      }),
    onSuccess: async (explanation) => {
      const key = explanationKey(instanceId, client, buildId)
      // A poll still in flight must not overwrite the new record.
      await queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData(key, explanation)
    },
  })
}

export function useAiSettings() {
  const { baseUrl, client, instanceId, token } = useApiContext()
  return useQuery({
    ...scopeOoreQueryOptions(instanceId, getAiSettingsOptions({ client })),
    enabled: !!baseUrl && !!token,
  })
}

export function useUpdateAiSettings() {
  const queryClient = useQueryClient()
  const { client, instanceId } = useApiContext()
  return useMutation({
    mutationFn: (body: UpdateAiSettingsRequest): Promise<AiSettings> =>
      updateAiSettings({ client, body }),
    onSuccess: (settings) => {
      queryClient.setQueryData(
        scopeOoreQueryKey(instanceId, getAiSettingsQueryKey({ client })),
        settings,
      )
      // The meta features say whether Explain shows on builds.
      return queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          getInstanceMetaQueryKey({ client }),
        ),
      })
    },
  })
}

export function useTestAiSettings() {
  const queryClient = useQueryClient()
  const { client, instanceId } = useApiContext()
  return useMutation({
    mutationFn: (): Promise<AiSettingsTestResponse> =>
      testAiSettings({ client }),
    // The test is a call too; refresh the count.
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          getAiSettingsQueryKey({ client }),
        ),
      }),
  })
}
