// Adding an app: which way this Oore adds one, and the requests.
import type { CreateProjectRequest } from '@oore/client/models'
import { createProject, createSampleProject } from '@oore/client/operations'
import { getSetupStatusOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { addsFromFolder } from './add-app'
import { scoped, spared, unsigned } from './cache'
import { client } from './client'
import { mutateActionAsked } from './refresh'

/**
 * Whether apps come from folders on this Mac. Read without waiting: the
 * sheet is part of a page already on screen.
 */
export function useAddsFromFolder(): () => boolean {
  const status = useQuery(() =>
    spared(unsigned(scoped(getSetupStatusOptions({ client: client() })))),
  )
  return () => addsFromFolder(status.isSuccess ? status.data : undefined)
}

export function useAddApp() {
  return mutateActionAsked(
    (body: CreateProjectRequest) => createProject({ client: client(), body }),
    // Only the list of apps changed; nothing is cached for the new one.
    'listProjects',
  )
}

/** Local Only: a Flutter app the daemon creates, to see a first build. */
export function useAddSampleApp() {
  return mutateActionAsked(
    () => createSampleProject({ client: client() }),
    'listProjects',
  )
}
