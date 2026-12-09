// Adding, changing, testing and deleting notification channels.
import type { NotificationChannel } from '@oore/client/models'
import {
  createNotificationChannel,
  deleteNotificationChannel,
  testNotificationChannel,
  updateNotificationChannel,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { createBody, updateBody, type ChannelEdit } from './channels'
import { client } from './client'
import { refresh } from './refresh'

export function useChannelActions() {
  const changed = () => refresh('Notification Channels')
  const save = useMutation(() => ({
    mutationFn: (edit: ChannelEdit) =>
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
    onSuccess: changed,
  }))
  const turn = useMutation(() => ({
    mutationFn: (channel: Pick<NotificationChannel, 'enabled' | 'id'>) =>
      updateNotificationChannel({
        client: client(),
        path: { id: channel.id },
        body: { enabled: !channel.enabled },
      }),
    onSuccess: changed,
  }))
  const test = useMutation(() => ({
    mutationFn: (id: string) =>
      testNotificationChannel({ client: client(), path: { id } }),
    onSuccess: changed,
  }))
  const remove = useMutation(() => ({
    mutationFn: (id: string) =>
      deleteNotificationChannel({ client: client(), path: { id } }),
    onSuccess: changed,
  }))
  return { remove, save, test, turn }
}
