// Approving or denying a device or a chat app that asks for a token.
import type { ApproveDeviceLoginRequest } from '@oore/client/models'
import {
  approveDeviceLogin,
  approveMcpOauthRequest,
  denyDeviceLogin,
  denyMcpOauthRequest,
} from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'

type Decision = { body: ApproveDeviceLoginRequest } | { deny: true }

export function useDeviceDecision(code: () => string) {
  return mutateAction(
    (decision: Decision) => {
      const path = { user_code: code() }
      return 'deny' in decision
        ? denyDeviceLogin({ client: client(), path })
        : approveDeviceLogin({ client: client(), path, body: decision.body })
    },
    'Auth',
    'API Tokens',
  )
}

export function useAppDecision(request: () => string) {
  return mutateAction((decision: Decision) => {
    const path = { request: request() }
    return 'deny' in decision
      ? denyMcpOauthRequest({ client: client(), path })
      : approveMcpOauthRequest({
          client: client(),
          path,
          body: decision.body,
        })
  }, 'API Tokens')
}
