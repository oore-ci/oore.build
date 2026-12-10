// Saving the signed-in person's own choices.
import type { NotificationPreferences } from '@oore/client/models'
import { updateNotificationPreferences } from '@oore/client/operations'
import { client } from './client'
import { mutateActionSettled } from './refresh'

export function useAccountActions() {
  const save = mutateActionSettled(
    (body: NotificationPreferences) =>
      updateNotificationPreferences({ client: client(), body }),
    'Users',
  )
  return { save }
}
