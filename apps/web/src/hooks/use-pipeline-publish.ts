import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type {
  AppStorePublishConfig,
  GooglePlayPublishConfig,
} from '@oore/client/models'
import {
  updatePipelineAppStorePublish,
  updatePipelineGooglePlayPublish,
} from '@oore/client/operations'
import {
  getPipelineAppStorePublishOptions,
  getPipelineAppStorePublishQueryKey,
  getPipelineGooglePlayPublishOptions,
  getPipelineGooglePlayPublishQueryKey,
  getPipelinePublishReadinessOptions,
} from '@oore/client/react-query'
import { useApiContext } from '@/hooks/use-api-context'
import {
  scopeOoreQueryKey,
  scopeOoreQueryOptions,
} from '@/lib/api-client/client'

export type {
  AppStorePublishConfig,
  GooglePlayCredentialsTestResponse as GooglePlayCredentialsTest,
  GooglePlayPublishConfig,
  PipelineAppStorePublishResponse as AppStorePublishResponse,
  PipelineGooglePlayPublishResponse as GooglePlayPublishResponse,
} from '@oore/client/models'

export function usePipelineGooglePlayPublish(
  pipelineId: string,
  options?: { enabled?: boolean },
) {
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useQuery({
    ...scopeOoreQueryOptions(
      instanceId,
      getPipelineGooglePlayPublishOptions({
        client,
        path: { pipeline_id: pipelineId },
      }),
    ),
    enabled: (options?.enabled ?? true) && !!baseUrl && !!token,
  })
}

export function useUpdatePipelineGooglePlayPublish(pipelineId: string) {
  const queryClient = useQueryClient()
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useMutation({
    mutationFn: async (config: GooglePlayPublishConfig) => {
      if (!baseUrl || !token) throw new Error('Not authenticated')
      return updatePipelineGooglePlayPublish({
        body: config,
        client,
        path: { pipeline_id: pipelineId },
      })
    },
    onSuccess: (response) => {
      queryClient.setQueryData(
        scopeOoreQueryKey(
          instanceId,
          getPipelineGooglePlayPublishQueryKey({
            client,
            path: { pipeline_id: pipelineId },
          }),
        ),
        response,
      )
    },
  })
}

export function usePipelineAppStorePublish(
  pipelineId: string,
  options?: { enabled?: boolean },
) {
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useQuery({
    ...scopeOoreQueryOptions(
      instanceId,
      getPipelineAppStorePublishOptions({
        client,
        path: { pipeline_id: pipelineId },
      }),
    ),
    enabled: (options?.enabled ?? true) && !!baseUrl && !!token,
  })
}

/**
 * What would stop the next store submission: read from App Store Connect
 * now, plus refusals remembered from the last one. The store is slow to
 * read, so this is fetched once and not polled.
 */
export function usePipelinePublishReadiness(
  pipelineId: string,
  options?: { enabled?: boolean },
) {
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useQuery({
    ...scopeOoreQueryOptions(
      instanceId,
      getPipelinePublishReadinessOptions({
        client,
        path: { pipeline_id: pipelineId },
      }),
    ),
    enabled: (options?.enabled ?? true) && !!baseUrl && !!token,
    staleTime: 5 * 60_000,
    retry: false,
  })
}

export function useUpdatePipelineAppStorePublish(pipelineId: string) {
  const queryClient = useQueryClient()
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useMutation({
    mutationFn: async (config: AppStorePublishConfig) => {
      if (!baseUrl || !token) throw new Error('Not authenticated')
      return updatePipelineAppStorePublish({
        body: config,
        client,
        path: { pipeline_id: pipelineId },
      })
    },
    onSuccess: (response) => {
      queryClient.setQueryData(
        scopeOoreQueryKey(
          instanceId,
          getPipelineAppStorePublishQueryKey({
            client,
            path: { pipeline_id: pipelineId },
          }),
        ),
        response,
      )
    },
  })
}
