// Saving and deleting tester groups.
import type { TesterGroupRequest } from '@oore/client/models'
import {
  createTesterGroup,
  deleteTesterGroup,
  updateTesterGroup,
} from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'

export function useTesterActions() {
  return {
    remove: mutateAction(
      (id: string) =>
        deleteTesterGroup({ client: client(), path: { group_id: id } }),
      'Testers',
    ),
    save: mutateAction(
      (sent: { id?: string; body: TesterGroupRequest }) =>
        sent.id
          ? updateTesterGroup({
              client: client(),
              path: { group_id: sent.id },
              body: sent.body,
            })
          : createTesterGroup({ client: client(), body: sent.body }),
      'Testers',
    ),
  }
}
