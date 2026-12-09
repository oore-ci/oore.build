// What a pipeline builds from its own settings, and changing it: the
// command per platform and the files each build keeps.
import type { Pipeline, UpdatePipelineRequest } from '@oore/client/models'

/** The platforms whose build command a pipeline can replace. */
const COMMANDED = ['android', 'ios', 'macos'] as const
type Commanded = (typeof COMMANDED)[number]

export interface BuildEdit {
  /** As typed, for each platform the pipeline builds. Empty is Oore's own. */
  commands: Array<{ platform: Commanded; command: string }>
  /** As typed: patterns separated by commas. */
  files: string
}

export function buildEditOf(pipeline: Pipeline): BuildEdit {
  const settings = pipeline.execution_config
  return {
    commands: COMMANDED.filter((platform) =>
      settings.platforms.includes(platform),
    ).map((platform) => ({
      platform,
      command: settings.platform_commands?.[platform] ?? '',
    })),
    files: settings.artifact_patterns.join(', '),
  }
}

/** Patterns as typed. A comma inside braces belongs to its pattern. */
export function patterns(typed: string): Array<string> {
  const found: Array<string> = []
  let depth = 0
  let now = ''
  for (const letter of typed) {
    if (letter === '{') depth += 1
    if (letter === '}') depth = Math.max(0, depth - 1)
    if (letter === ',' && depth === 0) {
      found.push(now)
      now = ''
    } else {
      now += letter
    }
  }
  return [...found, now].map((each) => each.trim()).filter(Boolean)
}

/** What to send for an edit. The rest of the build settings are kept. */
export function buildChanges(
  pipeline: Pipeline,
  edit: BuildEdit,
): UpdatePipelineRequest {
  const settings = pipeline.execution_config
  const commands = { ...settings.platform_commands }
  for (const { platform, command } of edit.commands) {
    commands[platform] = command.trim() || undefined
  }
  return {
    execution_config: {
      ...settings,
      platform_commands: commands,
      artifact_patterns: patterns(edit.files),
    },
  }
}
