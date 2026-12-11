// What a tester's Home lists: each app's newest good build with the files
// that install, then the earlier ones.
import type { Build } from '@oore/client/models'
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
      queryFn: async () => {
        try {
          const answer = await listBuildArtifacts({
            client: client(),
            body: { build_ids: ids.split(' ').filter(Boolean) },
          })
          return answer.artifacts
        } catch {
          // Without the files a build still opens; it just offers no install.
          return []
        }
      },
    }
  })
  return (buildId: string) =>
    (files.isSuccess ? files.data : []).filter(
      (file) => file.build_id === buildId,
    )
}
