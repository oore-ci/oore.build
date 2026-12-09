// What Add pipeline offers: the repository's pipeline files, and for a
// Flutter app with none a starter per platform, which builds from settings
// Oore keeps until the repository has a file.
import type {
  BuildPlatform,
  CreatePipelineRequest,
  ProjectAppDetection,
  RepositoryConfigFile,
} from '@oore/client/models'

interface Starter {
  platform: BuildPlatform
  title: string
  /** Left out where the runner's own build command is the right one. */
  command?: string
  files: string
  /** Builds without signing, so its first build can start at once. */
  runsNow: boolean
}

const STARTERS: ReadonlyArray<Starter> = [
  {
    platform: 'android',
    title: 'Android test app',
    command: 'flutter build apk --debug',
    files: 'build/app/outputs/flutter-apk/*.apk',
    runsNow: true,
  },
  {
    platform: 'ios',
    title: 'iOS test app',
    files: 'build/ios/ipa/*.ipa',
    runsNow: false,
  },
  {
    platform: 'macos',
    title: 'macOS app',
    files: 'build/macos/Build/Products/Release/*.app',
    runsNow: true,
  },
]

/** One thing a pipeline can build from. */
export interface Offer {
  id: string
  title: string
  /** What the pipeline is called until someone types a name. */
  name: string
  /** The file's workflows, when a push can ask for more than one. */
  workflows: Array<string>
  runsNow: boolean
  /** Absent for a file. */
  starter?: Starter
}

/** Stands for a file whose path the person types. */
export const TYPED = 'typed'

/** The repository's valid files first, then the starters for its platforms. */
export function offers(
  files: ReadonlyArray<RepositoryConfigFile>,
  detection: ProjectAppDetection | null | undefined,
): Array<Offer> {
  const found = files
    .filter((file) => file.valid)
    .map((file) => ({
      id: `file:${file.path}`,
      title: file.path,
      name: file.suggested_name,
      workflows: file.workflows.length > 1 ? file.workflows : [],
      runsNow: false,
    }))
  const platforms = detection?.flutter ? detection.platforms : []
  const starters = STARTERS.filter((starter) =>
    platforms.includes(starter.platform),
  ).map((starter) => ({
    id: starter.platform,
    title: starter.title,
    name: starter.title,
    workflows: [],
    runsNow: starter.runsNow,
    starter,
  }))
  return [...found, ...starters]
}

export interface PipelineAsked {
  /** Absent when the person types the file's path. */
  offer: Offer | undefined
  path: string
  name: string
  workflow: string
}

/** What to send, or nothing while the name or the file is missing. */
export function pipelineRequest(
  asked: PipelineAsked,
): CreatePipelineRequest | undefined {
  const name = asked.name.trim()
  if (!name) return undefined
  const starter = asked.offer?.starter
  if (starter) {
    return {
      name,
      execution_config: {
        platforms: [starter.platform],
        commands: { pre_build: [], build: [], post_build: [] },
        platform_commands: starter.command
          ? { [starter.platform]: starter.command }
          : {},
        artifact_patterns: [starter.files],
      },
      concurrency: { cancel_previous: true },
    }
  }
  const path = asked.offer ? asked.offer.title : asked.path.trim()
  if (!path) return undefined
  return {
    name,
    config_path: path,
    config_path_explicit: true,
    workflow: asked.offer?.workflows.includes(asked.workflow)
      ? asked.workflow
      : undefined,
  }
}
