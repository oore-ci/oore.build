// Starting a build by hand.
import type { Pipeline } from '@oore/client/models'
import { createBuild } from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export interface Run {
  projectId: string
  pipelineId: string
  branch: string
  /** Left out when the pipeline's file has one workflow or names its own. */
  workflow?: string
}

/** Pipelines a person can start: the ones switched on, by name. */
export function startable(pipelines: ReadonlyArray<Pipeline>): Array<Pipeline> {
  return pipelines
    .filter((pipeline) => pipeline.enabled)
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function useRunBuild() {
  return useMutation(() => ({
    mutationFn: (run: Run) =>
      createBuild({
        client: client(),
        path: { project_id: run.projectId },
        body: {
          pipeline_id: run.pipelineId,
          branch: run.branch.trim() || undefined,
          workflow: run.workflow || undefined,
        },
      }),
    onSuccess: () => refresh('Builds', 'Projects'),
  }))
}
