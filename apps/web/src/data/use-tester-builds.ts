// What a tester's Home lists: each app's newest good build with the files
// that install, then the earlier ones.
import type { Artifact, Build } from '@oore/client/models'
import { listBuildArtifacts } from '@oore/client/operations'
import { listBuildsOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo } from 'solid-js'
import { scoped } from './cache'
import { client } from './client'
import { newestPerApp } from './installs'
import { session } from './session'

/** Enough to reach back past a busy day of failed and running builds. */
const WINDOW = 100

export function useTesterBuilds() {
  const builds = useQuery(() =>
    scoped(listBuildsOptions({ client: client(), query: { limit: WINDOW } })),
  )
  return createMemo(() => newestPerApp(builds.data?.builds ?? []))
}

/**
 * The files of several builds in one request. Mount it once the builds are
 * known: the list is asked again often, the question only changes when a
 * new build lands.
 */
export function useBuildFiles(builds: () => ReadonlyArray<Build>) {
  const asked = createMemo(() =>
    builds()
      .map((build) => build.id)
      .join(' '),
  )
  const files = useQuery(() => {
    const ids = asked()
    const { instance, token } = session()
    return {
      queryKey: [instance.id, 'build-files', ids],
      enabled: !!token && ids !== '',
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          const answer = await listBuildArtifacts({
            client: client(),
            body: { build_ids: ids.split(' ').filter(Boolean) },
            signal,
          })
          return answer.artifacts
        } catch {
          if (signal.aborted) throw signal.reason
          // Without the files a build still opens; it just offers no install.
          return []
        }
      },
    }
  })
  const byBuild = createMemo(() => {
    const grouped = new Map<string, Array<Artifact>>()
    if (!files.isSuccess) return grouped
    for (const file of files.data) {
      const list = grouped.get(file.build_id)
      if (list) list.push(file)
      else grouped.set(file.build_id, [file])
    }
    return grouped
  })
  return (buildId: string) => byBuild().get(buildId) ?? []
}
