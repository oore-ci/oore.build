// Asks the daemon everything "Needs you" is made of. Home lists the answer
// and the shell puts a dot on the Home link when it is not empty.
import {
  getBuildInsightsOptions,
  getInboxOptions,
  listBuildsOptions,
  listOperatorIncidentsOptions,
  listProjectsOptions,
  listRecentFeedbackOptions,
  listReleasesOptions,
  listRunnersOptions,
  listSigningIdentitiesOptions,
} from '@oore/client/solid-query'
import { useQueries, useQuery } from '@tanstack/solid-query'
import { scoped } from './cache'
import { client } from './client'
import {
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

interface Asked<Answer> {
  readonly isError: boolean
  readonly data: Answer | undefined
}

/**
 * What a source said, or nothing when it failed or was never asked. One
 * source failing must not hide what the others found.
 */
export function answer<Answer>(source: Asked<Answer>, asked = true) {
  return asked && !source.isError ? source.data : undefined
}

/** What Home itself lists. "Needs you" reads the same answers. */
export function homeQueries() {
  const role = () => session().role
  const seesRunners = () => can(role(), 'runners:read')
  const builds = useQuery(() =>
    scoped(listBuildsOptions({ client: client(), query: { limit: 50 } })),
  )
  const insights = useQuery(() =>
    scoped(
      getBuildInsightsOptions({
        client: client(),
        query: { days: INSIGHTS_DAYS },
      }),
    ),
  )
  const projects = useQuery(() =>
    scoped(listProjectsOptions({ client: client(), query: { limit: 100 } })),
  )
  const runners = useQuery(() => {
    const options = scoped(
      listRunnersOptions({ client: client(), query: { limit: 1 } }),
    )
    return {
      ...options,
      enabled: options.enabled && seesRunners(),
    }
  })
  return { builds, insights, projects, runners, seesRunners }
}

/**
 * Everything that needs someone now, broken things first. Reading it waits
 * for the answers, so read it under `<Loading>`.
 */
export function useNeeds(): () => Array<Need> {
  const role = () => session().role
  const repairs = () => can(role(), 'integrations:write')
  const seesSigning = () => seesEveryApp(role())

  const { builds, insights, projects, runners, seesRunners } = homeQueries()
  const incidents = useQuery(() => {
    const options = scoped(
      listOperatorIncidentsOptions({
        client: client(),
        query: { status: 'open' },
      }),
    )
    return { ...options, enabled: options.enabled && repairs() }
  })
  const inbox = useQuery(() => scoped(getInboxOptions({ client: client() })))
  const releases = useQuery(() =>
    scoped(listReleasesOptions({ client: client(), query: { limit: 200 } })),
  )
  const feedback = useQuery(() =>
    scoped(
      listRecentFeedbackOptions({
        client: client(),
        query: { days: FEEDBACK_DAYS },
      }),
    ),
  )
  // Signing reminders look across every app, so only people who can see
  // every app's signing get them.
  const signing = useQueries(() => ({
    queries: (seesSigning() && projects.isSuccess
      ? projects.data.projects
      : []
    ).map((project) =>
      scoped(
        listSigningIdentitiesOptions({
          client: client(),
          path: { project_id: project.id },
        }),
      ),
    ),
  }))

  return () => {
    const now = nowSeconds()
    // Expiry moves by the day; the hour keeps the list still between ticks.
    const hour = Math.floor(now / HOUR) * HOUR
    const everyApp = answer(projects)?.projects ?? []
    const names = new Map(everyApp.map((project) => [project.id, project.name]))
    const identities = signing.flatMap(
      (source) => answer(source)?.identities ?? [],
    )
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
      ...feedbackNeeds(answer(feedback)?.feedback ?? [], now),
    ])
  }
}
