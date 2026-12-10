// Adding, changing and deleting the shared store keys.
import {
  createAppStoreConnectKey,
  createInstanceSecret,
  deleteAppStoreConnectKey,
  rotateInstanceSecret,
  updateAppStoreConnectKey,
} from '@oore/client/operations'
import { client } from './client'
import { base64 } from './files'
import { mutateAction } from './refresh'
import { PLAY_SECRET, type KeyEdit } from './store-keys'

const STALE = ['Store Credentials', 'Secrets', 'Pipelines']

export function useStoreKeyActions() {
  const save = mutateAction(
    async (sent: { edit: KeyEdit; playStored: boolean }) => {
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
    ...STALE,
  )
  const remove = mutateAction(
    (id: string) =>
      deleteAppStoreConnectKey({ client: client(), path: { id } }),
    ...STALE,
  )
  return { remove, save }
}
