import type {
  AuditLogCategory,
  AuditLogEntry,
  Build,
} from '@oore/client/models'
import { demoApi } from './api'
import { demoState } from '../state'
import { auditDetailTexts } from '../rules'
import { demoDelay, json, matchesQuery, nowEpoch, paginate } from './helpers'

const DAY = 86_400
const ACCESS_TYPES = new Set(
  'auth user api_token local_recovery_capability local_operator_request'.split(
    ' ',
  ),
)
const SYSTEM_ACTIONS = new Set([
  'retention_cleanup_completed',
  'artifact_expiry_cleanup_completed',
])
const BUILD_TYPES = new Set(
  'build release artifact artifact_download_token environment_promotion'.split(
    ' ',
  ),
)
const BUILD_ACTIONS = new Set(
  'release_freeze_set release_freeze_lifted release_notes_updated latest_install_link_created latest_install_link_deleted ios_device_self_registered pipeline_ios_device_registered'.split(
    ' ',
  ),
)

// The same rule as the daemon's `audit_category`.
function category(e: AuditLogEntry): AuditLogCategory {
  if (
    ACCESS_TYPES.has(e.resource_type) ||
    e.action.startsWith('project_member_')
  )
    return 'access'
  if (SYSTEM_ACTIONS.has(e.action)) return 'system'
  if (BUILD_TYPES.has(e.resource_type) || BUILD_ACTIONS.has(e.action))
    return 'builds'
  return 'settings'
}

/** Names the records entries refer to, indexed once per request. */
function createNameResolver() {
  const byId = <T extends { id: string }>(items: Array<T>) =>
    new Map(items.map((item) => [item.id, item]))
  const buildsById = byId(demoState.builds)
  const pipelinesById = byId(demoState.pipelines)
  const projectsById = byId(demoState.projects)
  const usersById = byId(demoState.users)
  const artifactBuild = new Map<string, Build>()
  const known = new Map<string, string>([['grp-demo-qa', 'QA team']])
  for (const u of demoState.users) known.set(u.id, u.display_name || u.email)
  for (const x of [
    ...demoState.projects,
    ...demoState.pipelines,
    ...demoState.runners,
    ...demoState.notificationChannels,
    ...demoState.apiTokens,
    ...demoState.testerGroups.values(),
  ]) {
    known.set(x.id, x.name)
  }
  for (const i of demoState.integrations)
    known.set(i.id, i.display_name ?? i.provider)
  for (const [buildId, list] of Object.entries(demoState.artifacts)) {
    const parent = buildsById.get(buildId)
    for (const a of list ?? []) {
      known.set(a.id, a.name)
      if (parent) artifactBuild.set(a.id, parent)
    }
  }

  return (entry: AuditLogEntry): AuditLogEntry => {
    const ids = [
      ...new Set([
        ...(entry.resource_id ? [entry.resource_id] : []),
        ...auditDetailTexts(entry.details),
      ]),
    ]
    const build = ids
      .map((id) => buildsById.get(id) ?? artifactBuild.get(id))
      .find(Boolean)
    const pipeline = build
      ? pipelinesById.get(build.pipeline_id)
      : ids.map((id) => pipelinesById.get(id)).find(Boolean)
    const project = projectsById.get(
      build?.project_id ??
        pipeline?.project_id ??
        ids.find((id) => projectsById.has(id)) ??
        '',
    )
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

export const auditLogHandlers = [
  demoApi.listAuditLogs(async ({ request }) => {
    await demoDelay(200)
    const p = new URL(request.url).searchParams
    const actorId = p.get('actor_id')
    const tokenId = p.get('token_id')
    const q = p.get('q')?.trim()
    const kind = p.get('category')
    const fromTs = Number(p.get('from_ts')) || undefined
    const toTs = Number(p.get('to_ts')) || undefined
    const filtered = demoState.auditLogs
      .map(createNameResolver())
      .filter(
        (e) =>
          (!actorId ||
            (actorId === 'system' ? !e.actor_id : e.actor_id === actorId)) &&
          (!tokenId || e.token_id === tokenId) &&
          (!kind || e.category === kind) &&
          (!q ||
            matchesQuery(q, [
              e.action,
              e.action.replaceAll('_', ' '),
              e.actor_email,
              e.actor_name,
              e.details,
              e.resource_id,
              e.project_name,
              e.pipeline_name,
            ])) &&
          (!fromTs || e.created_at >= fromTs) &&
          (!toTs || e.created_at <= toTs),
      )
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id)
    const page = paginate(filtered, p)
    return json({ entries: page.items, total: page.total })
  }),

  demoApi.getAuditLogActivity(async ({ request }) => {
    await demoDelay(150)
    const p = new URL(request.url).searchParams
    const span = Math.min(Number(p.get('days')) || 14, 90)
    const offset = (Number(p.get('utc_offset_minutes')) || 0) * 60
    const dayOf = (s: number) => Math.floor((s + offset) / DAY)
    const firstDay = dayOf(nowEpoch()) - (span - 1)
    const counts = new Map<number, number>()
    const actors = new Set<string>()
    let total = 0
    let problems = 0
    for (const e of demoState.auditLogs) {
      const day = dayOf(e.created_at)
      if (day < firstDay) continue
      total += 1
      counts.set(day, (counts.get(day) ?? 0) + 1)
      if (e.actor_id) actors.add(e.actor_id)
      if (/blocked|failed|not_allowed/.test(e.action)) problems += 1
    }
    return json({
      days: Array.from({ length: span }, (_, i) => {
        const day = firstDay + i
        return {
          date: new Date(day * DAY * 1000).toISOString().slice(0, 10),
          count: counts.get(day) ?? 0,
        }
      }),
      total,
      actors: actors.size,
      problems,
    })
  }),
]
