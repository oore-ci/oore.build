// Changing a runner: its name, the labels it answers to, how many builds
// it takes at once, its caches, and removing it.
import {
  deleteRunner,
  purgeRunnerCaches,
  updateRunner,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export interface RunnerEdit {
  name: string
  /** Labels people added, as typed: "release, gpu". */
  labels: string
  atOnce: number
}

export function useRunnerActions(runnerId: () => string) {
  const path = () => ({ runner_id: runnerId() })
  const changed = () => refresh('Runners')
  const update = useMutation(() => ({
    mutationFn: (body: {
      name: string
      custom_labels: Array<string>
      max_concurrent_builds: number
    }) => updateRunner({ client: client(), path: path(), body }),
    onSuccess: changed,
  }))
  const purge = useMutation(() => ({
    mutationFn: () => purgeRunnerCaches({ client: client(), path: path() }),
    onSuccess: changed,
  }))
  const remove = useMutation(() => ({
    mutationFn: () => deleteRunner({ client: client(), path: path() }),
    onSuccess: changed,
  }))
  return { purge, remove, update }
}
