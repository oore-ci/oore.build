import { demoApi } from './api'
import { HttpResponse } from 'msw'
import type {
  AuditLogCategory,
  AuditLogEntry,
  Build,
} from '@oore/client/models'
import { demoState } from '../state'
import { auditDetailTexts } from '../rules'
import { demoDelay, nowEpoch, paginate } from './helpers'

const DAY = 86_400

const ACCESS_RESOURCE_TYPES = new Set([
  'auth',
  'user',
  'api_token',
  'local_recovery_capability',
  'local_operator_request',
])
const SYSTEM_ACTIONS = new Set([
  'retention_cleanup_completed',
  'artifact_expiry_cleanup_completed',
])
const BUILD_RESOURCE_TYPES = new Set([
  'build',
  'release',
  'artifact',
  'artifact_download_token',
  'environment_promotion',
])
const BUILD_ACTIONS = new Set([
  'release_freeze_set',
  'release_freeze_lifted',
  'release_notes_updated',
  'latest_install_link_created',
  'latest_install_link_deleted',
  'ios_device_self_registered',
  'pipeline_ios_device_registered',
])

// The same rule as the daemon's `audit_category`.
function category(entry: AuditLogEntry): AuditLogCategory {
  if (
    ACCESS_RESOURCE_TYPES.has(entry.resource_type) ||
    entry.action.startsWith('project_member_')
  ) {
    return 'access'
  }
  if (SYSTEM_ACTIONS.has(entry.action)) return 'system'
  if (
    BUILD_RESOURCE_TYPES.has(entry.resource_type) ||
    BUILD_ACTIONS.has(entry.action)
  ) {
    return 'builds'
  }
  return 'settings'
}

function referencedIds(entry: AuditLogEntry) {
  const ids = entry.resource_id ? [entry.resource_id] : []
  for (const text of auditDetailTexts(entry.details)) {
    if (!ids.includes(text)) ids.push(text)
  }
  return ids
}

/** Names the records entries refer to, indexed once per request. */
function createNameResolver() {
  const buildsById = new Map(demoState.builds.map((b) => [b.id, b]))
  const pipelinesById = new Map(demoState.pipelines.map((p) => [p.id, p]))
  const projectsById = new Map(demoState.projects.map((p) => [p.id, p]))
  const usersById = new Map(demoState.users.map((u) => [u.id, u]))
  const artifactBuildById = new Map<string, Build>()
  const known = new Map<string, string>([
    ...demoState.users.map(
      (user) => [user.id, user.display_name || user.email] as const,
    ),
    ...demoState.projects.map((item) => [item.id, item.name] as const),
    ...demoState.pipelines.map((item) => [item.id, item.name] as const),
    ...demoState.runners.map((item) => [item.id, item.name] as const),
    ...demoState.integrations.map(
      (item) => [item.id, item.display_name ?? item.provider] as const,
    ),
    ...demoState.notificationChannels.map(
      (item) => [item.id, item.name] as const,
    ),
    ...demoState.apiTokens.map((item) => [item.id, item.name] as const),
    ['grp-demo-qa', 'QA team'],
    ...[...demoState.testerGroups.values()].map(
      (group) => [group.id, group.name] as const,
    ),
  ])
  for (const [buildId, list] of Object.entries(demoState.artifacts)) {
    const parent = buildsById.get(buildId)
    for (const artifact of list ?? []) {
      known.set(artifact.id, artifact.name)
      if (parent) artifactBuildById.set(artifact.id, parent)
    }
  }

  return (entry: AuditLogEntry): AuditLogEntry => {
    const ids = referencedIds(entry)
    let build: Build | undefined
    for (const id of ids) {
      build = buildsById.get(id) ?? artifactBuildById.get(id)
      if (build) break
    }
    const pipeline = build
      ? pipelinesById.get(build.pipeline_id)
      : ids.map((id) => pipelinesById.get(id)).find(Boolean)
    const projectId =
      build?.project_id ??
      pipeline?.project_id ??
      ids.find((id) => projectsById.has(id))
    const project = projectId ? projectsById.get(projectId) : undefined
    const actor = entry.actor_id ? usersById.get(entry.actor_id) : undefined
    const names: Record<string, string> = {}
    for (const id of ids) {
      const label = known.get(id)
      if (label !== undefined) names[id] = label
    }

    return {
      ...entry,
      actor_name: actor?.display_name ?? null,
      actor_kind: actor?.kind,
      category: category(entry),
      project_id: project?.id ?? null,
      project_name: project?.name ?? null,
      pipeline_id: pipeline?.id ?? null,
      pipeline_name: pipeline?.name ?? null,
      build_id: build?.id ?? null,
      build_number: build?.build_number ?? null,
      names,
    }
  }
}

function matchesSearch(entry: AuditLogEntry, query: string) {
  const needle = query.toLowerCase()
  return [
    entry.action,
    entry.action.replaceAll('_', ' '),
    entry.actor_email,
    entry.actor_name,
    entry.details,
    entry.resource_id,
    entry.project_name,
    entry.pipeline_name,
  ].some((value) => value?.toLowerCase().includes(needle))
}

export const auditLogHandlers = [
  demoApi.listAuditLogs(async ({ request }) => {
    await demoDelay(200)
    const params = new URL(request.url).searchParams
    const actorId = params.get('actor_id')
    const tokenId = params.get('token_id')
    const query = params.get('q')?.trim()
    const kind = params.get('category')
    const fromTs = Number(params.get('from_ts')) || undefined
    const toTs = Number(params.get('to_ts')) || undefined
    const resolveNames = createNameResolver()

    const filtered = demoState.auditLogs
      .map(resolveNames)
      .filter(
        (entry) =>
          (!actorId ||
            (actorId === 'system'
              ? !entry.actor_id
              : entry.actor_id === actorId)) &&
          (!tokenId || entry.token_id === tokenId) &&
          (!kind || entry.category === kind) &&
          (!query || matchesSearch(entry, query)) &&
          (!fromTs || entry.created_at >= fromTs) &&
          (!toTs || entry.created_at <= toTs),
      )
      .sort(
        (left, right) =>
          right.created_at - left.created_at || right.id - left.id,
      )

    const page = paginate(filtered, params)
    return HttpResponse.json({
      entries: page.items,
      total: page.total,
    })
  }),

  demoApi.getAuditLogActivity(async ({ request }) => {
    await demoDelay(150)
    const params = new URL(request.url).searchParams
    const span = Math.min(Number(params.get('days')) || 14, 90)
    const offset = (Number(params.get('utc_offset_minutes')) || 0) * 60
    const dayOf = (epochSecs: number) => Math.floor((epochSecs + offset) / DAY)
    const firstDay = dayOf(nowEpoch()) - (span - 1)
    const dayCounts = new Map<number, number>()
    const actorIds = new Set<string>()
    let total = 0
    let problems = 0

    for (const entry of demoState.auditLogs) {
      const day = dayOf(entry.created_at)
      if (day < firstDay) continue
      total += 1
      dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1)
      if (entry.actor_id) actorIds.add(entry.actor_id)
      if (/blocked|failed|not_allowed/.test(entry.action)) problems += 1
    }

    return HttpResponse.json({
      days: Array.from({ length: span }, (_, index) => {
        const day = firstDay + index
        return {
          date: new Date(day * DAY * 1000).toISOString().slice(0, 10),
          count: dayCounts.get(day) ?? 0,
        }
      }),
      total,
      actors: actorIds.size,
      problems,
    })
  }),
]
