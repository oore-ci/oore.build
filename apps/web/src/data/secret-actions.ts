// Secrets of the whole instance, of an app or of one pipeline: listed by
// name, never shown.
import {
  createInstanceSecret,
  createPipelineSecret,
  createProjectSecret,
  deleteInstanceSecret,
  deletePipelineSecret,
  deleteProjectSecret,
  rotateInstanceSecret,
  rotatePipelineSecret,
  rotateProjectSecret,
} from '@oore/client/operations'
import {
  listInstanceSecretsOptions,
  listPipelineSecretsOptions,
  listProjectSecretsOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { scoped } from './cache'
import { client } from './client'
import { mutateAction } from './refresh'

export type SecretScope =
  | 'instance'
  | { projectId: string }
  | { pipelineId: string }

function byScope<Made>(
  where: SecretScope,
  onInstance: () => Made,
  onProject: (projectId: string) => Made,
  onPipeline: (pipelineId: string) => Made,
): Made {
  if (where === 'instance') return onInstance()
  return 'projectId' in where
    ? onProject(where.projectId)
    : onPipeline(where.pipelineId)
}

export function useSecrets(scope: () => SecretScope) {
  const listed = useQuery(() =>
    byScope(
      scope(),
      () => scoped(listInstanceSecretsOptions({ client: client() })),
      (project_id) =>
        scoped(
          listProjectSecretsOptions({ client: client(), path: { project_id } }),
        ),
      (pipeline_id) =>
        scoped(
          listPipelineSecretsOptions({
            client: client(),
            path: { pipeline_id },
          }),
        ),
    ),
  )
  const add = mutateAction(
    (body: { name: string; value: string }) =>
      byScope(
        scope(),
        () => createInstanceSecret({ client: client(), body }),
        (project_id) =>
          createProjectSecret({ client: client(), path: { project_id }, body }),
        (pipeline_id) =>
          createPipelineSecret({
            client: client(),
            path: { pipeline_id },
            body,
          }),
      ),
    'Secrets',
  )
  const replace = mutateAction((sent: { name: string; value: string }) => {
    const body = { value: sent.value }
    return byScope(
      scope(),
      () =>
        rotateInstanceSecret({
          client: client(),
          path: { name: sent.name },
          body,
        }),
      (project_id) =>
        rotateProjectSecret({
          client: client(),
          path: { project_id, name: sent.name },
          body,
        }),
      (pipeline_id) =>
        rotatePipelineSecret({
          client: client(),
          path: { pipeline_id, name: sent.name },
          body,
        }),
    )
  }, 'Secrets')
  const remove = mutateAction(
    (name: string) =>
      byScope(
        scope(),
        () => deleteInstanceSecret({ client: client(), path: { name } }),
        (project_id) =>
          deleteProjectSecret({ client: client(), path: { project_id, name } }),
        (pipeline_id) =>
          deletePipelineSecret({
            client: client(),
            path: { pipeline_id, name },
          }),
      ),
    'Secrets',
  )
  return { add, listed, remove, replace }
}
