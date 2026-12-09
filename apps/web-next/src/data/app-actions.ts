// What a person can change about an app: its name and branch, its stores,
// who is in it, and its secrets.
import type {
  ProjectRole,
  UpdateProjectAppStoreConnectionRequest,
  UpdateProjectGooglePlayConnectionRequest,
  UpdateProjectRequest,
} from '@oore/client/models'
import {
  addProjectMember,
  createProjectSecret,
  deleteProject,
  deleteProjectAppStoreConnection,
  deleteProjectGooglePlayConnection,
  deleteProjectSecret,
  removeProjectMember,
  rotateProjectSecret,
  updateProject,
  updateProjectAppStoreConnection,
  updateProjectGooglePlayConnection,
  updateProjectMember,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export const APP_ROLES: Array<{ id: ProjectRole; title: string }> = [
  { id: 'maintainer', title: 'Maintainer' },
  { id: 'developer', title: 'Developer' },
  { id: 'viewer', title: 'Viewer' },
]

/** The roles a person can hold in an app. QA accounts only ever view. */
export function rolesFor(instanceRole: string | undefined) {
  return instanceRole === 'qa_viewer'
    ? APP_ROLES.filter((each) => each.id === 'viewer')
    : APP_ROLES
}

export function roleTitle(role: ProjectRole): string {
  return APP_ROLES.find((each) => each.id === role)?.title ?? role
}

export function useAppActions(projectId: () => string) {
  const path = () => ({ project_id: projectId() })
  /** One change to the app, and the answers it makes stale. */
  const change = <Sent, Made>(
    send: (sent: Sent) => Promise<Made>,
    ...stale: Array<string>
  ) =>
    useMutation(() => ({
      mutationFn: send,
      onSuccess: () => refresh(...stale),
    }))

  return {
    update: change(
      (body: UpdateProjectRequest) =>
        updateProject({ client: client(), path: path(), body }),
      'Projects',
    ),
    remove: change<void, unknown>(
      () => deleteProject({ client: client(), path: path() }),
      'Projects',
      'Builds',
    ),
    addMember: change(
      (body: { user_id: string; role: ProjectRole }) =>
        addProjectMember({ client: client(), path: path(), body }),
      'Project Members',
    ),
    changeMember: change(
      (sent: { userId: string; role: ProjectRole }) =>
        updateProjectMember({
          client: client(),
          path: { ...path(), user_id: sent.userId },
          body: { role: sent.role },
        }),
      'Project Members',
    ),
    removeMember: change(
      (userId: string) =>
        removeProjectMember({
          client: client(),
          path: { ...path(), user_id: userId },
        }),
      'Project Members',
    ),
    setAppStore: change(
      (body: UpdateProjectAppStoreConnectionRequest) =>
        updateProjectAppStoreConnection({
          client: client(),
          path: path(),
          body,
        }),
      'App Stores',
    ),
    clearAppStore: change<void, unknown>(
      () => deleteProjectAppStoreConnection({ client: client(), path: path() }),
      'App Stores',
    ),
    setPlay: change(
      (body: UpdateProjectGooglePlayConnectionRequest) =>
        updateProjectGooglePlayConnection({
          client: client(),
          path: path(),
          body,
        }),
      'App Stores',
    ),
    clearPlay: change<void, unknown>(
      () =>
        deleteProjectGooglePlayConnection({ client: client(), path: path() }),
      'App Stores',
    ),
    addSecret: change(
      (body: { name: string; value: string }) =>
        createProjectSecret({ client: client(), path: path(), body }),
      'Secrets',
    ),
    replaceSecret: change(
      (sent: { name: string; value: string }) =>
        rotateProjectSecret({
          client: client(),
          path: { ...path(), name: sent.name },
          body: { value: sent.value },
        }),
      'Secrets',
    ),
    removeSecret: change(
      (name: string) =>
        deleteProjectSecret({
          client: client(),
          path: { ...path(), name },
        }),
      'Secrets',
    ),
  }
}
