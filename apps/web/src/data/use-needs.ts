// Asks the daemon everything "Needs you" is made of. Home lists the answer
// and the shell puts a dot on the Home link when it is not empty.
import type { OoreClient } from '@oore/client/client'
import { listSigningIdentities } from '@oore/client/operations'
import {
  getBuildInsightsOptions,
  getInboxOptions,
  listApprovalRequestsOptions,
  listBuildsOptions,
  listOperatorIncidentsOptions,
  listProjectsOptions,
  listRecentFeedbackOptions,
  listReleasesOptions,
  listRunnersOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo } from 'solid-js'
import { answer } from './answer'
import { cache, scoped, spared, when } from './cache'
import { client } from './client'
import {
  agentNeeds,
  approvalNeeds,
  blockedBuilds,
  blockedNeeds,
  failingNeeds,
  feedbackNeeds,
  incidentNeed,
  noRunnerNeed,
  ranked,
  signingNeeds,
  testflightNeeds,
  type Need,
} from './needs'
import { can, seesEveryApp } from './permissions'
import { session } from './session'
import { signingExpiries } from './signing-expiry'
import { testflightExpiries } from './testflight-expiry'
import { nowSeconds } from './time'

/** A streak can be older than any shorter window would show. */
const INSIGHTS_DAYS = 90
const FEEDBACK_DAYS = 2
const HOUR = 3600

const SIGNING_EVERYWHERE = 'signingEverywhere'

/** One app's signing identities; an app that cannot say has none to remind of. */
async function signingOf(
  api: OoreClient,
  projectId: string,
  signal: AbortSignal,
) {
  try {
    const answer = await listSigningIdentities({
      client: api,
      path: { project_id: projectId },
      signal,
    })
    return answer.identities
  } catch {
    if (signal.aborted) throw signal.reason
    return []
  }
}

/** What Home itself lists. "Needs you" reads the same answers. */
export function homeQueries(includeRunners = true) {
  const role = () => session().role
  const seesRunners = () => includeRunners && can(role(), 'runners:read')
  const builds = useQuery(() =>
    scoped(listBuildsOptions({ client: client(), query: { limit: 50 } })),
  )
  const insights = useQuery(() =>
    spared(
      scoped(
        getBuildInsightsOptions({
          client: client(),
          query: { days: INSIGHTS_DAYS },
        }),
      ),
    ),
  )
  const projects = useQuery(() =>
    scoped(listProjectsOptions({ client: client(), query: { limit: 100 } })),
  )
  const runners = useQuery(() =>
    when(
      spared(
        scoped(listRunnersOptions({ client: client(), query: { limit: 1 } })),
      ),
      seesRunners(),
    ),
  )
  return { builds, insights, projects, runners, seesRunners }
}

/**
 * Everything that needs someone now, broken things first. Reading it waits
 * for the answers, so read it under `<Loading>`.
 */
export function useNeeds(
  sharedHome?: ReturnType<typeof homeQueries>,
): () => Array<Need> {
  const role = () => session().role
  const repairs = () => can(role(), 'integrations:write')
  const seesSigning = () => seesEveryApp(role())

  const { builds, insights, projects, runners, seesRunners } =
    sharedHome ?? homeQueries()
  const incidents = useQuery(() =>
    when(
      spared(
        scoped(
          listOperatorIncidentsOptions({
            client: client(),
            query: { status: 'open' },
          }),
        ),
      ),
      repairs(),
    ),
  )
  const inbox = useQuery(() =>
    spared(scoped(getInboxOptions({ client: client() }))),
  )
  const releases = useQuery(() =>
    spared(
      scoped(listReleasesOptions({ client: client(), query: { limit: 200 } })),
    ),
  )
  const agents = useQuery(() =>
    spared(
      scoped(
        listApprovalRequestsOptions({
          client: client(),
          query: { status: 'pending', limit: 20 },
        }),
      ),
    ),
  )
  const feedback = useQuery(() =>
    spared(
      scoped(
        listRecentFeedbackOptions({
          client: client(),
          query: { days: FEEDBACK_DAYS },
        }),
      ),
    ),
  )
  // Signing reminders look across every app, so only people who can see
  // every app's signing get them. It is one question whose inputs never
  // change: a question keyed on the list of apps starts over whenever an
  // app is added, while its first answer is still on the way.
  const signing = useQuery(() => {
    const api = client()
    const { instance, token } = session()
    const apps = scoped(
      listProjectsOptions({ client: api, query: { limit: 100 } }),
    )
    return {
      // Shaped like a generated key, so a signing change asks it again.
      queryKey: [instance.id, { _id: SIGNING_EVERYWHERE, tags: ['Projects'] }],
      enabled: !!token && seesSigning(),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const { projects: every } = await cache.ensureQueryData({
          queryKey: apps.queryKey,
          queryFn: apps.queryFn,
        })
        const found = await Promise.all(
          every.map((project) => signingOf(api, project.id, signal)),
        )
        return found.flat()
      },
    }
  })

  return createMemo(() => {
    const now = nowSeconds()
    // Expiry moves by the day; the hour keeps the list still between ticks.
    const hour = Math.floor(now / HOUR) * HOUR
    const everyApp = answer(projects)?.projects ?? []
    const names = new Map(everyApp.map((project) => [project.id, project.name]))
    const identities = answer(signing, seesSigning()) ?? []
    return ranked([
      ...(answer(runners, seesRunners())?.online_total === 0
        ? [noRunnerNeed()]
        : []),
      ...blockedNeeds(blockedBuilds(answer(builds)?.builds ?? []), now),
      ...(answer(incidents, repairs())?.incidents ?? []).map(incidentNeed),
      ...failingNeeds(answer(insights)?.failing_pipelines ?? [], now),
      ...signingNeeds(signingExpiries(identities, hour), names, hour),
      ...testflightNeeds(
        testflightExpiries(answer(releases)?.releases ?? [], hour),
        hour,
      ),
      ...approvalNeeds(answer(inbox)?.items ?? [], now),
      ...agentNeeds(answer(agents)?.approval_requests ?? [], now),
      ...feedbackNeeds(answer(feedback)?.feedback ?? [], now),
    ])
  })
}
