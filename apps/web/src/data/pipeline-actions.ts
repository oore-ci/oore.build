// What a person can change about a pipeline.
import type {
  AppStorePublishConfig,
  GooglePlayPublishConfig,
  Pipeline,
  UpdatePipelineAndroidSigningRequest,
  UpdatePipelineIosSigningRequest,
  UpdatePipelineRequest,
} from '@oore/client/models'
import {
  deletePipeline,
  syncPipelineIosSigning,
  updatePipeline,
  updatePipelineAndroidSigning,
  updatePipelineAppStorePublish,
  updatePipelineGooglePlayPublish,
  updatePipelineIosSigning,
} from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'

/** The events a repository can start a pipeline with. */
export const START_EVENTS = [
  { id: 'push', title: 'Pushes' },
  { id: 'pull_request', title: 'Pull requests' },
  { id: 'tag_push', title: 'Tags' },
]

export interface PipelineEdit {
  name: string
  file: string
  workflow: string
  events: Array<string>
  /** As typed: names or patterns, separated by commas. */
  branches: string
  timeoutMinutes: number
}

export function editOf(pipeline: Pipeline): PipelineEdit {
  return {
    name: pipeline.name,
    file: pipeline.config_path,
    workflow: pipeline.workflow ?? '',
    events: pipeline.trigger_config.events,
    branches: pipeline.trigger_config.branches.join(', '),
    timeoutMinutes: pipeline.timeout_minutes,
  }
}

/** What to send for an edit. The rest of the trigger setup is kept. */
export function changes(
  pipeline: Pipeline,
  edit: PipelineEdit,
): UpdatePipelineRequest {
  const file = edit.file.trim()
  return {
    name: edit.name.trim(),
    config_path: file,
    config_path_explicit:
      file === pipeline.config_path ? pipeline.config_path_explicit : true,
    workflow: edit.workflow.trim() || null,
    timeout_minutes: edit.timeoutMinutes,
    trigger_config: {
      ...pipeline.trigger_config,
      events: edit.events,
      branches: edit.branches
        .split(',')
        .map((branch) => branch.trim())
        .filter(Boolean),
    },
  }
}

export function usePipelineActions(pipelineId: () => string) {
  const path = () => ({ pipeline_id: pipelineId() })
  return {
    remove: mutateAction(
      () => deletePipeline({ client: client(), path: path() }),
      'Pipelines',
      'Projects',
    ),
    setAndroid: mutateAction(
      (body: UpdatePipelineAndroidSigningRequest) =>
        updatePipelineAndroidSigning({ client: client(), path: path(), body }),
      'Pipeline Signing',
      'Projects',
    ),
    setAppStore: mutateAction(
      (body: AppStorePublishConfig) =>
        updatePipelineAppStorePublish({ client: client(), path: path(), body }),
      'Pipelines',
      'Pipeline Publishing',
    ),
    setIos: mutateAction(
      async (body: UpdatePipelineIosSigningRequest) => {
        const api = client()
        const saved = await updatePipelineIosSigning({
          client: api,
          path: path(),
          body,
        })
        // Signing Oore manages needs its certificate and profiles from App
        // Store Connect before a build, and Apple's refusal belongs here.
        if (body.enabled && body.mode === 'api') {
          await syncPipelineIosSigning({ client: api, path: path() })
        }
        return saved
      },
      'Pipeline Signing',
      'Projects',
    ),
    setPlay: mutateAction(
      (body: GooglePlayPublishConfig) =>
        updatePipelineGooglePlayPublish({
          client: client(),
          path: path(),
          body,
        }),
      'Pipelines',
      'Pipeline Publishing',
    ),
    update: mutateAction(
      (body: UpdatePipelineRequest) =>
        updatePipeline({ client: client(), path: path(), body }),
      'Pipelines',
      'Projects',
    ),
  }
}
