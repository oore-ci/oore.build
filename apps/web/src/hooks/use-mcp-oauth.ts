import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type {
  ApproveMcpOAuthRequest,
  McpOAuthDecision,
} from '@oore/client/models'
import {
  approveMcpOauthRequest,
  denyMcpOauthRequest,
} from '@oore/client/operations'
import {
  getMcpOauthRequestOptions,
  getMcpOauthRequestQueryKey,
  listApiTokensQueryKey,
} from '@oore/client/react-query'
import { useApiContext } from '@/hooks/use-api-context'
import {
  scopeOoreQueryKey,
  scopeOoreQueryOptions,
} from '@/lib/api-client/client'

/** A chat client's request to connect, by the id in the consent link. */
export function useMcpOAuthRequest(request: string | undefined) {
  const { baseUrl, client, instanceId, token } = useApiContext()
  const query = scopeOoreQueryOptions(
    instanceId,
    getMcpOauthRequestOptions({ client, path: { request: request ?? '' } }),
  )

  return useQuery({
    ...query,
    enabled: !!baseUrl && !!token && !!request,
    retry: false,
  })
}

function useDecideMcpOAuth(
  decide: (
    request: string,
    body: ApproveMcpOAuthRequest,
  ) => Promise<McpOAuthDecision>,
) {
  const queryClient = useQueryClient()
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useMutation({
    mutationFn: ({
      request,
      body,
    }: {
      request: string
      body?: ApproveMcpOAuthRequest
    }) => {
      if (!baseUrl || !token) {
        return Promise.reject(new Error('Not authenticated'))
      }
      return decide(request, body ?? {})
    },
    onSuccess: (_decision, { request }) => {
      void queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          getMcpOauthRequestQueryKey({ client, path: { request } }),
        ),
      })
      void queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          listApiTokensQueryKey({ client }),
        ),
      })
    },
  })
}

export function useApproveMcpOAuth() {
  const { client } = useApiContext()
  return useDecideMcpOAuth((request, body) =>
    approveMcpOauthRequest({ client, path: { request }, body }),
  )
}

export function useDenyMcpOAuth() {
  const { client } = useApiContext()
  return useDecideMcpOAuth((request) =>
    denyMcpOauthRequest({ client, path: { request } }),
  )
}
