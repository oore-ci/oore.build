import { demoApi } from './api'
import { HttpResponse } from 'msw'
import { ago } from '../seed'
import { demoState } from '../state'
import { demoDelay } from './helpers'

export const artifactHandlers = [
  demoApi.generateDownloadLink(async () => {
    await demoDelay(200)
    return HttpResponse.json({
      download_url: '#demo-download',
      expires_at: ago(-3600), // 1 hour from now
    })
  }),
  demoApi.createArtifactInstallLink(async ({ params }) => {
    await demoDelay(200)
    const artifact = Object.values(demoState.artifacts)
      .flatMap((artifacts) => artifacts ?? [])
      .find((candidate) => candidate.id === params.artifact_id)
    const ios = artifact?.artifact_type === 'ipa'
    return HttpResponse.json({
      platform: ios ? 'ios' : 'android',
      install_url: ios
        ? 'itms-services://?action=download-manifest&url=https%3A%2F%2Fdemo.oore.build%2Fmanifest.plist'
        : '#demo-download',
      download_url: '#demo-download',
      manifest_url: ios ? 'https://demo.oore.build/manifest.plist' : undefined,
      expires_at: ago(-3600),
    })
  }),
]
