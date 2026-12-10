// Connecting, repairing and disconnecting sources.
import type { GitLabStartRequest } from '@oore/client/models'
import {
  checkGitlabPersonalToken,
  createLocalGitIntegration,
  deleteIntegration,
  githubStart,
  gitlabAuthorize,
  gitlabStart,
  replaceGitlabPersonalToken,
  rotateGitlabRepositoryWebhookSecret,
  syncInstallations,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export function useSourceActions() {
  const changed = () => refresh('Integrations', 'Inbox')
  const github = useMutation(() => ({
    mutationFn: (body: { webhook_url: string; redirect_url: string }) =>
      githubStart({ client: client(), body }),
  }))
  const gitlab = useMutation(() => ({
    mutationFn: (body: GitLabStartRequest) =>
      gitlabStart({ client: client(), body }),
    onSuccess: changed,
  }))
  const folder = useMutation(() => ({
    mutationFn: (body: { repository_path: string; display_name?: string }) =>
      createLocalGitIntegration({ client: client(), body }),
    onSuccess: changed,
  }))
  const authorize = useMutation(() => ({
    mutationFn: (body: { integration_id: string; redirect_url: string }) =>
      gitlabAuthorize({ client: client(), body }),
  }))
  const sync = useMutation(() => ({
    mutationFn: (id: string) =>
      syncInstallations({ client: client(), path: { id }, body: {} }),
    onSuccess: changed,
  }))
  const check = useMutation(() => ({
    mutationFn: (id: string) =>
      checkGitlabPersonalToken({ client: client(), path: { id } }),
    onSuccess: changed,
  }))
  const replace = useMutation(() => ({
    mutationFn: (sent: { id: string; token: string }) =>
      replaceGitlabPersonalToken({
        client: client(),
        path: { id: sent.id },
        body: { access_token: sent.token },
      }),
    onSuccess: changed,
  }))
  const webhook = useMutation(() => ({
    mutationFn: (repositoryId: string) =>
      rotateGitlabRepositoryWebhookSecret({
        client: client(),
        path: { id: repositoryId },
      }),
  }))
  const disconnect = useMutation(() => ({
    mutationFn: (id: string) =>
      deleteIntegration({ client: client(), path: { id } }),
    onSuccess: changed,
  }))
  return {
    authorize,
    check,
    disconnect,
    folder,
    github,
    gitlab,
    replace,
    sync,
    webhook,
  }
}
