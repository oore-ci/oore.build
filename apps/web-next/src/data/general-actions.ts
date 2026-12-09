// Saving general settings. Each kind of answer has its own endpoint, and
// only what changed is sent.
import type { InstancePreferences, RuntimeMode } from '@oore/client/models'
import {
  configureExternalAccessOidc,
  updateAiSettings,
  updateExternalAccessNetworkSettings,
  updateExternalAccessTrustedProxySettings,
  updateInstancePreferences,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import {
  aiBody,
  networkBody,
  oidcBody,
  preferencesBody,
  proxyBody,
  unsaved,
  type GeneralEdit,
  type NetworkEdit,
  type SignInEdit,
} from './general'
import { refresh } from './refresh'

export function useGeneralActions() {
  const changed = () => refresh('Instance Settings', 'Runners')
  const save = useMutation(() => ({
    mutationFn: async (sent: {
      preferences: InstancePreferences
      before: GeneralEdit
      now: GeneralEdit
    }) => {
      const count = unsaved(sent.before, sent.now)
      if (count.preferences > 0) {
        await updateInstancePreferences({
          client: client(),
          body: preferencesBody(sent.preferences, sent.now),
        })
      }
      if (count.ai > 0) {
        await updateAiSettings({ client: client(), body: aiBody(sent.now) })
      }
    },
    onSettled: changed,
  }))
  const network = useMutation(() => ({
    mutationFn: (edit: NetworkEdit) =>
      updateExternalAccessNetworkSettings({
        client: client(),
        body: networkBody(edit),
      }),
    onSuccess: changed,
  }))
  const signIn = useMutation(() => ({
    mutationFn: async (sent: {
      preferences: InstancePreferences
      edit: SignInEdit
    }) => {
      const { edit, preferences } = sent
      if (edit.mode === 'trusted_proxy') {
        await updateExternalAccessTrustedProxySettings({
          client: client(),
          body: proxyBody(edit),
        })
      } else {
        await configureExternalAccessOidc({
          client: client(),
          body: oidcBody(edit),
        })
      }
      if (edit.mode !== preferences.remote_auth_mode) {
        await updateInstancePreferences({
          client: client(),
          body: {
            key_storage_mode: preferences.key_storage_mode,
            remote_auth_mode: edit.mode,
          },
        })
      }
    },
    onSettled: changed,
  }))
  /** Turning external access on or off signs everyone out. */
  const reach = useMutation(() => ({
    mutationFn: (sent: {
      preferences: Pick<
        InstancePreferences,
        'key_storage_mode' | 'remote_auth_mode'
      >
      mode: RuntimeMode
    }) =>
      updateInstancePreferences({
        client: client(),
        body: {
          key_storage_mode: sent.preferences.key_storage_mode,
          remote_auth_mode: sent.preferences.remote_auth_mode,
          runtime_mode: sent.mode,
        },
      }),
    onSuccess: changed,
  }))
  return { network, reach, save, signIn }
}
