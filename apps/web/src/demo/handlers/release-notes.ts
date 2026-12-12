import { demoApi } from './api'
import { HttpResponse } from 'msw'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { demoState } from '../state'
import { demoDelay, demoError } from './helpers'
import type { Build, VersionReleaseNotes } from '@oore/client/models'

const notFound = (version: string) =>
  demoError(`No release notes for ${version} yet`, 'not_found', 404)

/** The notes every build of `build`'s app version shares. */
export function demoNotesForBuild(build: Build): VersionReleaseNotes | null {
  if (!build.version_name) return null
  return (
    demoState.releaseNotes.find(
      (notes) =>
        notes.project_id === build.project_id &&
        notes.version_name === build.version_name,
    ) ?? null
  )
}

export const releaseNotesHandlers = [
  demoApi.getReleaseNotes(async ({ params, request }) => {
    await demoDelay(120)
    const projectId = String(params.project_id)
    const versionName = String(params.version_name)
    const persona = getDemoPersonaFromRequest(request)
    if (!getDemoProjectRole(persona, projectId)) return notFound(versionName)
    const notes = demoState.releaseNotes.find(
      (entry) =>
        entry.project_id === projectId && entry.version_name === versionName,
    )
    return notes ? HttpResponse.json(notes) : notFound(versionName)
  }),
]
