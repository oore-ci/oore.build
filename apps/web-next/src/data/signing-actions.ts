// Changing an app's signing library: adding an identity, replacing its
// files, deleting it.
import type { CreateSigningIdentityRequest } from '@oore/client/models'
import {
  createSigningIdentity,
  deleteSigningIdentity,
  updateSigningIdentity,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { base64 } from './files'
import { refresh } from './refresh'
import type { IdentityUpload } from './signing'

async function body(
  upload: IdentityUpload,
): Promise<CreateSigningIdentityRequest> {
  const file = upload.file
  if (!file) throw new Error('No file picked')
  const name = upload.name.trim()
  if (upload.kind === 'android_keystore') {
    return {
      kind: upload.kind,
      name,
      android: {
        keystore_base64: await base64(file),
        keystore_filename: file.name,
        store_password: upload.password,
        key_alias: upload.keyAlias.trim(),
        key_password: upload.keyPassword || upload.password,
      },
    }
  }
  return {
    kind: upload.kind,
    name,
    ios: {
      p12_base64: await base64(file),
      p12_filename: file.name,
      p12_password: upload.password,
      profiles: await Promise.all(
        upload.profiles.map(async (profile) => ({
          profile_base64: await base64(profile),
          profile_filename: profile.name,
        })),
      ),
    },
  }
}

export function useSigningActions(projectId: () => string) {
  const changed = () => refresh('Projects', 'Pipeline Signing')
  /** Adds an identity, or replaces the files of the one named. */
  const save = useMutation(() => ({
    mutationFn: async (sent: {
      upload: IdentityUpload
      replaces: string | undefined
    }) => {
      const made = await body(sent.upload)
      return sent.replaces
        ? updateSigningIdentity({
            client: client(),
            path: { project_id: projectId(), identity_id: sent.replaces },
            body: { name: made.name, android: made.android, ios: made.ios },
          })
        : createSigningIdentity({
            client: client(),
            path: { project_id: projectId() },
            body: made,
          })
    },
    onSuccess: changed,
  }))
  const remove = useMutation(() => ({
    mutationFn: (identityId: string) =>
      deleteSigningIdentity({
        client: client(),
        path: { project_id: projectId(), identity_id: identityId },
      }),
    onSuccess: changed,
  }))
  return { remove, save }
}
