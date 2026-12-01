import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { ListApprovalRequestsData } from '@oore/client/models'
import {
  approveApprovalRequest,
  denyApprovalRequest,
} from '@oore/client/operations'
import {
  getApprovalRequestOptions,
  getApprovalRequestQueryKey,
  listApprovalRequestsOptions,
  listApprovalRequestsQueryKey,
} from '@oore/client/react-query'
import { useApiContext } from '@/hooks/use-api-context'
import {
  scopeOoreQueryKey,
  scopeOoreQueryOptions,
} from '@/lib/api-client/client'

type ListApprovalRequestsParams = NonNullable<ListApprovalRequestsData['query']>

/** Waiting requests are checked again on this cadence. */
const APPROVAL_POLL_MS = 15_000

export function useApprovalRequests(params?: ListApprovalRequestsParams) {
  const { baseUrl, client, instanceId, token } = useApiContext()
  return useQuery({
    ...scopeOoreQueryOptions(
      instanceId,
      listApprovalRequestsOptions({ client, query: params }),
    ),
    enabled: !!baseUrl && !!token,
    refetchInterval: APPROVAL_POLL_MS,
  })
}

export function useApprovalRequest(id: string) {
  const { baseUrl, client, instanceId, token } = useApiContext()
  return useQuery({
    ...scopeOoreQueryOptions(
      instanceId,
      getApprovalRequestOptions({
        client,
        path: { approval_request_id: id },
      }),
    ),
    enabled: !!baseUrl && !!token,
  })
}

/** Approve (runs the call once, as the token) or deny a request. */
export function useDecideApprovalRequest() {
  const queryClient = useQueryClient()
  const { baseUrl, client, instanceId, token } = useApiContext()
  return useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => {
      if (!baseUrl || !token) {
        return Promise.reject(new Error('Not authenticated'))
      }
      const options = { client, path: { approval_request_id: id } }
      return approve
        ? approveApprovalRequest(options)
        : denyApprovalRequest(options)
    },
    onSettled: (_data, _error, { id }) => {
      void queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          listApprovalRequestsQueryKey({ client }),
        ),
      })
      void queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          getApprovalRequestQueryKey({
            client,
            path: { approval_request_id: id },
          }),
        ),
      })
    },
  })
}
