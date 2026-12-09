// An app as a list shows it: the project, how its last build ended, and its
// newest build when that is recent enough to be known.
import type {
  Build,
  BuildStatus,
  Project,
  ProjectBuildInsights,
} from '@oore/client/models'

export interface AppLine {
  project: Project
  /** How its newest finished build ended. Absent before the first one. */
  status: BuildStatus | undefined
  /** Its newest build, when that is among the recent ones. */
  latest: Build | undefined
}

function byLastBuild(a: Project, b: Project): number {
  return (b.last_build_at ?? 0) - (a.last_build_at ?? 0)
}

/** Apps with the one built last first. `recent` is newest first. */
export function appLines(
  projects: ReadonlyArray<Project>,
  ended: ReadonlyArray<ProjectBuildInsights>,
  recent: ReadonlyArray<Build>,
): Array<AppLine> {
  const status = new Map(ended.map((app) => [app.project_id, app.last_status]))
  return [...projects].sort(byLastBuild).map((project) => ({
    project,
    status: status.get(project.id),
    latest: recent.find((build) => build.project_id === project.id),
  }))
}
