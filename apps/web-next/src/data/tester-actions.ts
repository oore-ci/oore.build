// Saving and deleting tester groups.
import type { TesterGroupRequest } from '@oore/client/models'
import {
  createTesterGroup,
  deleteTesterGroup,
  updateTesterGroup,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export function useTesterActions() {
  const changed = () => refresh('Testers')
  const save = useMutation(() => ({
    mutationFn: (sent: { id?: string; body: TesterGroupRequest }) =>
      sent.id
        ? updateTesterGroup({
            client: client(),
            path: { group_id: sent.id },
            body: sent.body,
          })
        : createTesterGroup({ client: client(), body: sent.body }),
    onSuccess: changed,
  }))
  const remove = useMutation(() => ({
    mutationFn: (id: string) =>
      deleteTesterGroup({ client: client(), path: { group_id: id } }),
    onSuccess: changed,
  }))
  return { remove, save }
}
