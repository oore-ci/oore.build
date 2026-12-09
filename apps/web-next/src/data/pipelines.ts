// A pipeline in a line: what starts it, and what is wrong with its file.
import type { Pipeline, Project } from '@oore/client/models'

const EVENTS = new Map([
  ['push', 'pushes'],
  ['pull_request', 'pull requests'],
  ['tag_push', 'tags'],
  ['merge_request', 'merge requests'],
])

function listed(items: Array<string>): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/** A repository Oore reads from a folder on the Mac tells it nothing. */
export function sendsEvents(project: Project): boolean {
  return !!project.repository_id && project.repository_provider !== 'local_git'
}

/**
 * What starts the pipeline, such as "Pushes to main". A repository Oore
 * reads from a folder sends no events, so its pipelines run by hand or on a
 * schedule.
 */
export function triggers(pipeline: Pipeline, sendsEvents: boolean): string {
  const schedules = pipeline.trigger_config.schedules?.length ?? 0
  const scheduled =
    schedules > 0
      ? `${schedules} ${schedules === 1 ? 'schedule' : 'schedules'}`
      : ''
  if (!sendsEvents) return scheduled || 'Run by hand'
  const { branches, events } = pipeline.trigger_config
  const when =
    events.length === 0
      ? 'every repository event'
      : listed(
          events.map(
            (event) => EVENTS.get(event) ?? event.replace(/[_-]+/g, ' '),
          ),
        )
  const where = branches.length > 0 ? ` to ${branches.join(', ')}` : ''
  const sentence = `${when.charAt(0).toUpperCase()}${when.slice(1)}${where}`
  return scheduled ? `${sentence}, ${scheduled}` : sentence
}

/** What is wrong with the pipeline's file, or nothing when it is fine. */
export function trouble(pipeline: Pipeline): string | undefined {
  const health = pipeline.health
  if (!health || health.state === 'ok') return undefined
  const file = health.path ?? pipeline.config_path
  switch (health.state) {
    case 'file_missing':
      return `${file} is not on ${health.branch}`
    case 'file_invalid':
      return `${file} is not valid`
    case 'workflow_missing':
      return pipeline.workflow
        ? `${file} has no workflow ${pipeline.workflow}`
        : `${file} has no workflow`
  }
}
