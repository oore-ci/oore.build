// Making and revoking API tokens.
import type { CreateApiTokenRequest } from '@oore/client/models'
import { createApiToken, revokeApiToken } from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'

export function useTokenActions() {
  return {
    create: mutateAction(
      (body: CreateApiTokenRequest) =>
        createApiToken({ client: client(), body }),
      'API Tokens',
    ),
    revoke: mutateAction(
      (id: string) =>
        revokeApiToken({ client: client(), path: { token_id: id } }),
      'API Tokens',
    ),
  }
}
