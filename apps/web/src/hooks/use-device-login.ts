import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type {
  ApproveDeviceLoginRequest,
  DeviceLoginRequestSummary,
} from '@oore/client/models'
import { approveDeviceLogin, denyDeviceLogin } from '@oore/client/operations'
import {
  getDeviceLoginOptions,
  getDeviceLoginQueryKey,
  listApiTokensQueryKey,
} from '@oore/client/react-query'
import { useApiContext } from '@/hooks/use-api-context'
import {
  scopeOoreQueryKey,
  scopeOoreQueryOptions,
} from '@/lib/api-client/client'

/** A device sign-in request, looked up by the code the device shows. */
export function useDeviceLoginRequest(userCode: string | undefined) {
  const { baseUrl, client, instanceId, token } = useApiContext()
  const query = scopeOoreQueryOptions(
    instanceId,
    getDeviceLoginOptions({ client, path: { user_code: userCode ?? '' } }),
  )

  return useQuery({
    ...query,
    enabled: !!baseUrl && !!token && !!userCode,
    retry: false,
  })
}

function useDecideDeviceLogin(
  decide: (
    userCode: string,
    body: ApproveDeviceLoginRequest,
  ) => Promise<DeviceLoginRequestSummary>,
) {
  const queryClient = useQueryClient()
  const { baseUrl, client, instanceId, token } = useApiContext()

  return useMutation({
    mutationFn: ({
      userCode,
      body,
    }: {
      userCode: string
      body?: ApproveDeviceLoginRequest
    }) => {
      if (!baseUrl || !token) {
        return Promise.reject(new Error('Not authenticated'))
      }
      return decide(userCode, body ?? {})
    },
    onSuccess: (summary, { userCode }) => {
      queryClient.setQueryData(
        scopeOoreQueryKey(
          instanceId,
          getDeviceLoginQueryKey({ client, path: { user_code: userCode } }),
        ),
        summary,
      )
      void queryClient.invalidateQueries({
        queryKey: scopeOoreQueryKey(
          instanceId,
          listApiTokensQueryKey({ client }),
        ),
      })
    },
  })
}

export function useApproveDeviceLogin() {
  const { client } = useApiContext()
  return useDecideDeviceLogin((userCode, body) =>
    approveDeviceLogin({ client, path: { user_code: userCode }, body }),
  )
}

export function useDenyDeviceLogin() {
  const { client } = useApiContext()
  return useDecideDeviceLogin((userCode) =>
    denyDeviceLogin({ client, path: { user_code: userCode } }),
  )
}
