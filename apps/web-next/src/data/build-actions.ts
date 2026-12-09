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
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'
import { session } from './session'

function changed(): void {
  refresh('Builds', 'Inbox')
}

export function useBuildActions(buildId: () => string) {
  const path = () => ({ build_id: buildId() })
  const cancel = useMutation(() => ({
    mutationFn: () => cancelBuild({ client: client(), path: path() }),
    onSuccess: changed,
  }))
  const runAgain = useMutation(() => ({
    mutationFn: () => rerunBuild({ client: client(), path: path() }),
    onSuccess: changed,
  }))
  const retryStep = useMutation(() => ({
    mutationFn: (step: string) =>
      retryBuildStep({ client: client(), path: path(), body: { step } }),
    onSuccess: changed,
  }))
  const approve = useMutation(() => ({
    mutationFn: () =>
      approveBuild({ client: client(), path: path(), body: {} }),
    onSuccess: changed,
  }))
  const reject = useMutation(() => ({
    mutationFn: (reason: string) =>
      rejectBuild({
        client: client(),
        path: path(),
        body: { reason: reason.trim() || undefined },
      }),
    onSuccess: changed,
  }))
  return { approve, cancel, reject, retryStep, runAgain }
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
