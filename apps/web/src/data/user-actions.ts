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
import { client } from './client'
import { mutateAction } from './refresh'

export function useUserActions() {
  const act = <Sent, Made>(send: (sent: Sent) => Promise<Made>) =>
    mutateAction(send, 'Users')
  return {
    addService: act((body: { name: string; role: UserRole }) =>
      createServiceAccount({ client: client(), body }),
    ),
    disable: act((id: string) =>
      deleteUser({ client: client(), path: { user_id: id } }),
    ),
    enable: act((id: string) =>
      reEnableUser({ client: client(), path: { user_id: id } }),
    ),
    invite: act((body: { email: string; role: UserRole }) =>
      inviteUser({ client: client(), body }),
    ),
    setRole: act((sent: { id: string; role: UserRole }) =>
      updateUserRole({
        client: client(),
        path: { user_id: sent.id },
        body: { role: sent.role },
      }),
    ),
  }
}
