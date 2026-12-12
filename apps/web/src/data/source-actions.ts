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
import { mutateAction } from './refresh'

export function useSourceActions() {
  const act = <Sent, Made>(send: (sent: Sent) => Promise<Made>) =>
    mutateAction(send, 'Integrations', 'Inbox')
  return {
    authorize: useMutation(() => ({
      mutationFn: (body: { integration_id: string; redirect_url: string }) =>
        gitlabAuthorize({ client: client(), body }),
    })),
    check: act((id: string) =>
      checkGitlabPersonalToken({ client: client(), path: { id } }),
    ),
    disconnect: act((id: string) =>
      deleteIntegration({ client: client(), path: { id } }),
    ),
    folder: act((body: { repository_path: string; display_name?: string }) =>
      createLocalGitIntegration({ client: client(), body }),
    ),
    github: useMutation(() => ({
      mutationFn: (body: { webhook_url: string; redirect_url: string }) =>
        githubStart({ client: client(), body }),
    })),
    gitlab: act((body: GitLabStartRequest) =>
      gitlabStart({ client: client(), body }),
    ),
    replace: act((sent: { id: string; token: string }) =>
      replaceGitlabPersonalToken({
        client: client(),
        path: { id: sent.id },
        body: { access_token: sent.token },
      }),
    ),
    sync: act((id: string) =>
      syncInstallations({ client: client(), path: { id }, body: {} }),
    ),
    webhook: useMutation(() => ({
      mutationFn: (repositoryId: string) =>
        rotateGitlabRepositoryWebhookSecret({
          client: client(),
          path: { id: repositoryId },
        }),
    })),
  }
}
