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

/**
 * The AI explanation of a failed build, or null when nobody asked for one.
 * Polls while the model is writing it.
 */
export function useBuildExplanation(buildId: string, enabled: boolean) {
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
    refetchInterval: (query) =>
      query.state.data?.status === 'pending' ? 2000 : false,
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
    onSuccess: (explanation) =>
      queryClient.setQueryData(
        explanationKey(instanceId, client, buildId),
        explanation,
      ),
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
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes('"getInstanceMeta"'),
      })
    },
  })
}

export function useTestAiSettings() {
  const { client } = useApiContext()
  return useMutation({
    mutationFn: (): Promise<AiSettingsTestResponse> =>
      testAiSettings({ client }),
  })
}
