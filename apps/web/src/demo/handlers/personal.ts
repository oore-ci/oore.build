import { HttpResponse } from 'msw'
import type {
  InboxItem,
  NotificationPreferences,
  ReleaseState,
} from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { demoState } from '../state'
import { ago } from '../seed'
import { demoDelay, json } from './helpers'

const DAY = 86_400
const RELEASE_WORDS = new Map<ReleaseState, string>([
  ['blocked', 'was refused by the store'],
  ['in_review', 'is in review'],
  ['approved', 'was approved'],
  ['rejected', 'was rejected'],
  ['rolling', 'is rolling out'],
  ['paused', 'was paused'],
  ['halted', 'was halted'],
  ['complete', 'is live'],
  ['failed', 'failed'],
])
const DEFAULT_PREFS: NotificationPreferences = {
  my_builds: 'failed',
  approvals: true,
  followed_releases: true,
  email: false,
  browser: true,
  weekly_digest: false,
}
const projectName = (id: string) =>
  demoState.projects.find((p) => p.id === id)?.name ?? 'App'
const prefsResponse = (
  email: string,
  preferences: NotificationPreferences,
) => ({
  preferences,
  email_available: demoState.notificationChannels.some(
    (c) => c.channel_type === 'email' && c.enabled,
  ),
  email_address: email,
})

function inboxFor(request: Request): Array<InboxItem> {
  const persona = getDemoPersonaFromRequest(request)
  const since = ago(7 * DAY)
  const items: Array<InboxItem> = []
  for (const b of demoState.builds) {
    const role = getDemoProjectRole(persona, b.project_id)
    if (!role) continue
    const base = {
      detail: b.branch ?? '',
      project_id: b.project_id,
      project_name: projectName(b.project_id),
      build_id: b.id,
    }
    if (b.approval?.state === 'pending' && role === 'maintainer') {
      items.push({
        ...base,
        id: `approval:${b.id}`,
        kind: 'approval',
        title: `Build #${b.build_number} waits for your approval`,
        at: b.approval.requested_at ?? b.created_at,
      })
    }
    if (
      (b.status === 'failed' || b.status === 'timed_out') &&
      b.trigger_actor === persona.email &&
      (b.finished_at ?? b.updated_at) >= since
    ) {
      items.push({
        ...base,
        id: `failed:${b.id}`,
        kind: 'failed_build',
        title: `Your build #${b.build_number} failed`,
        at: b.finished_at ?? b.updated_at,
      })
    }
  }
  const pinned = new Set(demoState.favoriteProjects[persona.userId] ?? [])
  for (const r of demoState.releases) {
    if (!pinned.has(r.project_id)) continue
    const name = projectName(r.project_id)
    for (const e of demoState.releaseHistory[r.id] ?? []) {
      const words = RELEASE_WORDS.get(e.to_state)
      if (e.at < since || !words) continue
      items.push({
        id: `release:${e.id}`,
        kind: 'release',
        title: `${name} ${r.version_name ?? 'release'} ${words}`,
        detail:
          r.store !== 'app_store'
            ? `Google Play · ${r.track}`
            : r.track === 'testflight'
              ? 'TestFlight'
              : 'App Store',
        project_id: r.project_id,
        project_name: name,
        build_id: r.build_id ?? undefined,
        release_id: r.id,
        at: e.at,
      })
    }
  }
  return items.sort((a, b) => b.at - a.at).slice(0, 50)
}

export const personalHandlers = [
  demoApi.getNotificationPreferences(async ({ request }) => {
    await demoDelay(100)
    const p = getDemoPersonaFromRequest(request)
    return json(
      prefsResponse(
        p.email,
        demoState.notificationPreferences.get(p.userId) ?? DEFAULT_PREFS,
      ),
    )
  }),

  demoApi.updateNotificationPreferences(async ({ request }) => {
    await demoDelay(150)
    const p = getDemoPersonaFromRequest(request)
    const body: NotificationPreferences = await request.json()
    demoState.notificationPreferences.set(p.userId, body)
    return json(prefsResponse(p.email, body))
  }),

  demoApi.getInbox(async ({ request }) => {
    await demoDelay(120)
    return json({ items: inboxFor(request) })
  }),

  ...(['addProjectFavorite', 'removeProjectFavorite'] as const).map((op) =>
    demoApi[op](async ({ params, request }) => {
      await demoDelay(100)
      const { userId } = getDemoPersonaFromRequest(request)
      const pid = String(params.project_id)
      const list = demoState.favoriteProjects[userId] ?? []
      demoState.favoriteProjects[userId] =
        op === 'addProjectFavorite'
          ? list.includes(pid)
            ? list
            : [...list, pid]
          : list.filter((id) => id !== pid)
      return new HttpResponse(null, { status: 204 })
    }),
  ),
]
