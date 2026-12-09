// Changing who is on this instance: inviting, roles, switching an account
// off and on, and service accounts.
import type { UserRole } from '@oore/client/models'
import {
  createServiceAccount,
  deleteUser,
  inviteUser,
  reEnableUser,
  updateUserRole,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export function useUserActions() {
  const changed = () => refresh('Users')
  const invite = useMutation(() => ({
    mutationFn: (body: { email: string; role: UserRole }) =>
      inviteUser({ client: client(), body }),
    onSuccess: changed,
  }))
  const addService = useMutation(() => ({
    mutationFn: (body: { name: string; role: UserRole }) =>
      createServiceAccount({ client: client(), body }),
    onSuccess: changed,
  }))
  const setRole = useMutation(() => ({
    mutationFn: (sent: { id: string; role: UserRole }) =>
      updateUserRole({
        client: client(),
        path: { user_id: sent.id },
        body: { role: sent.role },
      }),
    onSuccess: changed,
  }))
  const disable = useMutation(() => ({
    mutationFn: (id: string) =>
      deleteUser({ client: client(), path: { user_id: id } }),
    onSuccess: changed,
  }))
  const enable = useMutation(() => ({
    mutationFn: (id: string) =>
      reEnableUser({ client: client(), path: { user_id: id } }),
    onSuccess: changed,
  }))
  return { addService, disable, enable, invite, setRole }
}
