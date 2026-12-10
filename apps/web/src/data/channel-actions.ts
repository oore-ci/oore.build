// Adding, changing, testing and deleting notification channels.
import type { NotificationChannel } from '@oore/client/models'
import {
  createNotificationChannel,
  deleteNotificationChannel,
  testNotificationChannel,
  updateNotificationChannel,
} from '@oore/client/operations'
import { createBody, updateBody, type ChannelEdit } from './channels'
import { client } from './client'
import { mutateAction } from './refresh'

export function useChannelActions() {
  const act = <Sent, Made>(send: (sent: Sent) => Promise<Made>) =>
    mutateAction(send, 'Notification Channels')
  return {
    remove: act((id: string) =>
      deleteNotificationChannel({ client: client(), path: { id } }),
    ),
    save: act((edit: ChannelEdit) =>
      edit.id
        ? updateNotificationChannel({
            client: client(),
            path: { id: edit.id },
            body: updateBody(edit),
          })
        : createNotificationChannel({
            client: client(),
            body: createBody(edit),
          }),
    ),
    test: act((id: string) =>
      testNotificationChannel({ client: client(), path: { id } }),
    ),
    turn: act((channel: Pick<NotificationChannel, 'enabled' | 'id'>) =>
      updateNotificationChannel({
        client: client(),
        path: { id: channel.id },
        body: { enabled: !channel.enabled },
      }),
    ),
  }
}
