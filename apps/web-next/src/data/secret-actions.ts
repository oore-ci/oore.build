// Secrets of an app or of one pipeline: listed by name, never shown.
import {
  createPipelineSecret,
  createProjectSecret,
  deletePipelineSecret,
  deleteProjectSecret,
  rotatePipelineSecret,
  rotateProjectSecret,
} from '@oore/client/operations'
import {
  listPipelineSecretsOptions,
  listProjectSecretsOptions,
} from '@oore/client/solid-query'
import { useMutation, useQuery } from '@tanstack/solid-query'
import { scoped } from './cache'
import { client } from './client'
import { refresh } from './refresh'

export type SecretScope = { projectId: string } | { pipelineId: string }

export function useSecrets(scope: () => SecretScope) {
  const changed = () => refresh('Secrets')
  const listed = useQuery(() => {
    const where = scope()
    return 'projectId' in where
      ? scoped(
          listProjectSecretsOptions({
            client: client(),
            path: { project_id: where.projectId },
          }),
        )
      : scoped(
          listPipelineSecretsOptions({
            client: client(),
            path: { pipeline_id: where.pipelineId },
          }),
        )
  })
  const add = useMutation(() => ({
    mutationFn: (body: { name: string; value: string }) => {
      const where = scope()
      return 'projectId' in where
        ? createProjectSecret({
            client: client(),
            path: { project_id: where.projectId },
            body,
          })
        : createPipelineSecret({
            client: client(),
            path: { pipeline_id: where.pipelineId },
            body,
          })
    },
    onSuccess: changed,
  }))
  const replace = useMutation(() => ({
    mutationFn: (sent: { name: string; value: string }) => {
      const where = scope()
      const body = { value: sent.value }
      return 'projectId' in where
        ? rotateProjectSecret({
            client: client(),
            path: { project_id: where.projectId, name: sent.name },
            body,
          })
        : rotatePipelineSecret({
            client: client(),
            path: { pipeline_id: where.pipelineId, name: sent.name },
            body,
          })
    },
    onSuccess: changed,
  }))
  const remove = useMutation(() => ({
    mutationFn: (name: string) => {
      const where = scope()
      return 'projectId' in where
        ? deleteProjectSecret({
            client: client(),
            path: { project_id: where.projectId, name },
          })
        : deletePipelineSecret({
            client: client(),
            path: { pipeline_id: where.pipelineId, name },
          })
    },
    onSuccess: changed,
  }))
  return { add, listed, remove, replace }
}
