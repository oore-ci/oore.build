// Add app: from a folder on the Mac where Oore runs Local Only, and from a
// connected repository everywhere else. The daemon refuses the other way.
import type { CreateProjectRequest, SetupStatus } from '@oore/client/models'
import { refusal } from './refusal'

export function addsFromFolder(
  status: Pick<SetupStatus, 'runtime_mode'> | null | undefined,
): boolean {
  return status?.runtime_mode === 'local'
}

/** The folder's own name, which the app is called until someone types one. */
export function folderName(path: string): string {
  return path.trim().split('/').filter(Boolean).at(-1) ?? ''
}

export interface AppAsked {
  folder: boolean
  path: string
  repositoryId: string
  name: string
  branch: string
}

/** What to send, or nothing while the name or the source is missing. */
export function appRequest(asked: AppAsked): CreateProjectRequest | undefined {
  const name = asked.name.trim()
  const source = asked.folder ? asked.path.trim() : asked.repositoryId
  if (!name || !source) return undefined
  const default_branch = asked.branch.trim() || undefined
  return asked.folder
    ? { name, default_branch, local_repository_path: source }
    : { name, default_branch, repository_id: source }
}

/** The daemon names the field it refused; people see it as "Path". */
export function addAppRefusal(cause: unknown): string {
  return refusal(cause, 'Could not add the app').replace(
    'local_repository_path',
    'The path',
  )
}
