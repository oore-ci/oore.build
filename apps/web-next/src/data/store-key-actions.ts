// Adding, changing and deleting the shared store keys.
import {
  createAppStoreConnectKey,
  createInstanceSecret,
  deleteAppStoreConnectKey,
  rotateInstanceSecret,
  updateAppStoreConnectKey,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { base64 } from './files'
import { refresh } from './refresh'
import { PLAY_SECRET, type KeyEdit } from './store-keys'

export function useStoreKeyActions() {
  const changed = () => refresh('Store Credentials', 'Secrets', 'Pipelines')
  const save = useMutation(() => ({
    mutationFn: async (sent: { edit: KeyEdit; playStored: boolean }) => {
      const { edit } = sent
      const file = edit.files.at(0)
      if (edit.store === 'google_play') {
        const value = (await file?.text()) ?? ''
        return sent.playStored
          ? rotateInstanceSecret({
              client: client(),
              path: { name: PLAY_SECRET },
              body: { value },
            })
          : createInstanceSecret({
              client: client(),
              body: { name: PLAY_SECRET, value },
            })
      }
      const named = {
        name: edit.name.trim(),
        key_id: edit.keyId.trim(),
        issuer_id: edit.issuerId.trim(),
      }
      if (edit.id) {
        return updateAppStoreConnectKey({
          client: client(),
          path: { id: edit.id },
          body: {
            ...named,
            private_key_base64: file ? await base64(file) : undefined,
          },
        })
      }
      return createAppStoreConnectKey({
        client: client(),
        body: {
          ...named,
          private_key_base64: file ? await base64(file) : '',
        },
      })
    },
    onSuccess: changed,
  }))
  const remove = useMutation(() => ({
    mutationFn: (id: string) =>
      deleteAppStoreConnectKey({ client: client(), path: { id } }),
    onSuccess: changed,
  }))
  return { remove, save }
}
