// Changing a runner: its name, the labels it answers to, how many builds
// it takes at once, its caches, and removing it.
import {
  deleteRunner,
  purgeRunnerCaches,
  updateRunner,
} from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'

export interface RunnerEdit {
  name: string
  /** Labels people added, as typed: "release, gpu". */
  labels: string
  atOnce: number
}

export function useRunnerActions(runnerId: () => string) {
  const path = () => ({ runner_id: runnerId() })
  return {
    purge: mutateAction(
      () => purgeRunnerCaches({ client: client(), path: path() }),
      'Runners',
    ),
    remove: mutateAction(
      () => deleteRunner({ client: client(), path: path() }),
      'Runners',
    ),
    update: mutateAction(
      (body: {
        name: string
        custom_labels: Array<string>
        max_concurrent_builds: number
      }) => updateRunner({ client: client(), path: path(), body }),
      'Runners',
    ),
  }
}
