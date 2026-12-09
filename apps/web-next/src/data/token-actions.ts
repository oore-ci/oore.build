// Making and revoking API tokens.
import type { CreateApiTokenRequest } from '@oore/client/models'
import { createApiToken, revokeApiToken } from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export function useTokenActions() {
  const changed = () => refresh('API Tokens')
  const create = useMutation(() => ({
    mutationFn: (body: CreateApiTokenRequest) =>
      createApiToken({ client: client(), body }),
    onSuccess: changed,
  }))
  const revoke = useMutation(() => ({
    mutationFn: (id: string) =>
      revokeApiToken({ client: client(), path: { token_id: id } }),
    onSuccess: changed,
  }))
  return { create, revoke }
}
