// Saving the Storage page: where files go, and the cleanup policy.
import {
  updateArtifactStorageSettings,
  updateRetentionPolicy,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'
import { cleanupBody, locationBody, unsaved, type StorageEdit } from './storage'

/** Sends only the answers that changed. */
export function useSaveStorage() {
  return useMutation(() => ({
    mutationFn: async (sent: { before: StorageEdit; now: StorageEdit }) => {
      const changed = unsaved(sent.before, sent.now)
      if (changed.location > 0) {
        await updateArtifactStorageSettings({
          client: client(),
          body: locationBody(sent.now),
        })
      }
      if (changed.cleanup > 0) {
        await updateRetentionPolicy({
          client: client(),
          body: cleanupBody(sent.now),
        })
      }
    },
    onSettled: () => refresh('Instance Settings', 'Retention Policy'),
  }))
}
