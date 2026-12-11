import { demoApi } from './api'
import { HttpResponse } from 'msw'
import type {
  InboxItem,
  NotificationPreferences,
  ReleaseState,
} from '@oore/client/models'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { demoState } from '../state'
import { ago } from '../seed'
import { demoDelay } from './helpers'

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

function releasePlace(store: string, track: string) {
  if (store !== 'app_store') return `Google Play · ${track}`
  return track === 'testflight' ? 'TestFlight' : 'App Store'
}

function preferencesFor(userId: string): NotificationPreferences {
  return (
    demoState.notificationPreferences.get(userId) ?? {
      my_builds: 'failed',
      approvals: true,
      followed_releases: true,
      email: false,
      browser: true,
      weekly_digest: false,
    }
  )
}

function projectName(projectId: string) {
  return (
    demoState.projects.find((project) => project.id === projectId)?.name ??
    'App'
  )
}

function inboxFor(request: Request): Array<InboxItem> {
  const persona = getDemoPersonaFromRequest(request)
  const since = ago(7 * DAY)
  const items: Array<InboxItem> = []
  for (const build of demoState.builds) {
    const role = getDemoProjectRole(persona, build.project_id)
    if (!role) continue
    if (build.approval?.state === 'pending' && role === 'maintainer') {
      items.push({
        id: `approval:${build.id}`,
        kind: 'approval',
        title: `Build #${build.build_number} waits for your approval`,
        detail: build.branch ?? '',
        project_id: build.project_id,
        project_name: projectName(build.project_id),
        build_id: build.id,
        at: build.approval.requested_at ?? build.created_at,
      })
    }
    if (
      (build.status === 'failed' || build.status === 'timed_out') &&
      build.trigger_actor === persona.email &&
      (build.finished_at ?? build.updated_at) >= since
    ) {
      items.push({
        id: `failed:${build.id}`,
        kind: 'failed_build',
        title: `Your build #${build.build_number} failed`,
        detail: build.branch ?? '',
        project_id: build.project_id,
        project_name: projectName(build.project_id),
        build_id: build.id,
        at: build.finished_at ?? build.updated_at,
      })
    }
  }
  const pinned = new Set(demoState.favoriteProjects[persona.userId] ?? [])
  for (const release of demoState.releases) {
    if (!pinned.has(release.project_id)) continue
    for (const entry of demoState.releaseHistory[release.id] ?? []) {
      const words = RELEASE_WORDS.get(entry.to_state)
      if (entry.at < since || !words) continue
      const name = projectName(release.project_id)
      items.push({
        id: `release:${entry.id}`,
        kind: 'release',
        title: `${name} ${release.version_name ?? 'release'} ${words}`,
        detail: releasePlace(release.store, release.track),
        project_id: release.project_id,
        project_name: name,
        build_id: release.build_id ?? undefined,
        release_id: release.id,
        at: entry.at,
      })
    }
  }
  return items.sort((left, right) => right.at - left.at).slice(0, 50)
}

export const personalHandlers = [
  demoApi.getNotificationPreferences(async ({ request }) => {
    await demoDelay(100)
    const persona = getDemoPersonaFromRequest(request)
    return HttpResponse.json({
      preferences: preferencesFor(persona.userId),
      email_available: demoState.notificationChannels.some(
        (channel) => channel.channel_type === 'email' && channel.enabled,
      ),
      email_address: persona.email,
    })
  }),

  demoApi.updateNotificationPreferences(async ({ request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    const body: NotificationPreferences = await request.json()
    demoState.notificationPreferences.set(persona.userId, body)
    return HttpResponse.json({
      preferences: body,
      email_available: demoState.notificationChannels.some(
        (channel) => channel.channel_type === 'email' && channel.enabled,
      ),
      email_address: persona.email,
    })
  }),

  demoApi.getInbox(async ({ request }) => {
    await demoDelay(120)
    return HttpResponse.json({ items: inboxFor(request) })
  }),

  demoApi.addProjectFavorite(async ({ params, request }) => {
    await demoDelay(100)
    const persona = getDemoPersonaFromRequest(request)
    const projectId = String(params.project_id)
    const pinned = demoState.favoriteProjects[persona.userId] ?? []
    if (!pinned.includes(projectId)) pinned.push(projectId)
    demoState.favoriteProjects[persona.userId] = pinned
    return new HttpResponse(null, { status: 204 })
  }),

  demoApi.removeProjectFavorite(async ({ params, request }) => {
    await demoDelay(100)
    const persona = getDemoPersonaFromRequest(request)
    demoState.favoriteProjects[persona.userId] = (
      demoState.favoriteProjects[persona.userId] ?? []
    ).filter((id) => id !== String(params.project_id))
    return new HttpResponse(null, { status: 204 })
  }),
]
