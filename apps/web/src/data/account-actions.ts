// Saving the signed-in person's own choices.
import type { NotificationPreferences } from '@oore/client/models'
import { updateNotificationPreferences } from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export function useAccountActions() {
  const save = useMutation(() => ({
    mutationFn: (body: NotificationPreferences) =>
      updateNotificationPreferences({ client: client(), body }),
    onSettled: () => refresh('Users'),
  }))
  return { save }
}
