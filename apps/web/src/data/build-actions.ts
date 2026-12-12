// What a person can do to a build. Each answer from the daemon refreshes
// the lists and pages that show builds.
import {
  approveBuild,
  cancelBuild,
  createArtifactInstallLink,
  generateDownloadLink,
  rejectBuild,
  rerunBuild,
  retryBuildStep,
} from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'
import { session } from './session'

export function useBuildActions(buildId: () => string) {
  const path = () => ({ build_id: buildId() })
  const act = <Sent, Made>(send: (sent: Sent) => Promise<Made>) =>
    mutateAction(send, 'Builds', 'Inbox')
  return {
    approve: act(() =>
      approveBuild({ client: client(), path: path(), body: {} }),
    ),
    cancel: act(() => cancelBuild({ client: client(), path: path() })),
    reject: act((reason: string) =>
      rejectBuild({
        client: client(),
        path: path(),
        body: { reason: reason.trim() || undefined },
      }),
    ),
    retryStep: act((step: string) =>
      retryBuildStep({ client: client(), path: path(), body: { step } }),
    ),
    runAgain: act(() => rerunBuild({ client: client(), path: path() })),
  }
}

/** A short-lived address the browser can download the file from. */
export async function downloadAddress(artifactId: string): Promise<string> {
  const link = await generateDownloadLink({
    client: client(),
    path: { artifact_id: artifactId },
  })
  return new URL(link.download_url, session().instance.baseUrl).href
}

/**
 * A short-lived address that installs the file on the phone that opens it:
 * the download on Android, the install prompt on an iPhone.
 */
export async function installAddress(artifactId: string): Promise<string> {
  const link = await createArtifactInstallLink({
    client: client(),
    path: { artifact_id: artifactId },
  })
  return new URL(link.install_url, session().instance.baseUrl).href
}
