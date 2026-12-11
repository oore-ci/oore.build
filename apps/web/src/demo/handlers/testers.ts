import { HttpResponse } from 'msw'
import * as z from 'zod'
import type {
  BuildRetention,
  RecentFeedback,
  TesterGroup,
  TesterGroupMember,
} from '@oore/client/models'

import { demoApi } from './api'
import { ago } from '../seed'
import { demoState } from '../state'
import { demoDelay, demoNotFound, findVisibleBuild, parseBody } from './helpers'

const DAY = 86_400

const groupSchema = z.object({
  name: z.string(),
  member_user_ids: z.array(z.string()),
})
const registrationSchema = z.object({ device_name: z.string().nullish() })

function members(userIds: Array<string>): Array<TesterGroupMember> {
  return userIds.flatMap((id) => {
    const user = demoState.users.find((candidate) => candidate.id === id)
    return user
      ? [{ user_id: user.id, email: user.email, name: user.display_name }]
      : []
  })
}

/** What retention will do with a build, for the build page. */
export function demoRetention(buildId: string): BuildRetention {
  const live = demoState.releases.some(
    (release) =>
      release.build_id === buildId &&
      ['rolling', 'paused', 'in_review', 'complete'].includes(release.state),
  )
  const build = demoState.builds.find((candidate) => candidate.id === buildId)
  return {
    kept: false,
    kept_by_release: live,
    kept_by_status: false,
    expires_at: live ? null : (build?.created_at ?? ago(0)) + 30 * DAY,
  }
}

export const testerHandlers = [
  demoApi.listTesterGroups(async () => {
    await demoDelay(120)
    return HttpResponse.json({ groups: [...demoState.testerGroups.values()] })
  }),

  demoApi.createTesterGroup(async ({ request }) => {
    const body = await parseBody(request, groupSchema)
    const group: TesterGroup = {
      id: `tg-demo-${crypto.randomUUID().slice(0, 8)}`,
      name: body.name,
      members: members(body.member_user_ids),
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.testerGroups.set(group.id, group)
    return HttpResponse.json(group)
  }),

  demoApi.updateTesterGroup(async ({ params, request }) => {
    const existing = demoState.testerGroups.get(String(params.group_id))
    if (!existing) return demoNotFound('Group')
    const body = await parseBody(request, groupSchema)
    const group = {
      ...existing,
      name: body.name,
      members: members(body.member_user_ids),
      updated_at: ago(0),
    }
    demoState.testerGroups.set(group.id, group)
    return HttpResponse.json(group)
  }),

  demoApi.deleteTesterGroup(({ params }) => {
    demoState.testerGroups.delete(String(params.group_id))
    return new HttpResponse(null, { status: 204 })
  }),

  demoApi.listRecentFeedback(async ({ request }) => {
    await demoDelay(150)
    const days = Number(new URL(request.url).searchParams.get('days') ?? 7)
    const since = ago(days * DAY)
    const feedback: Array<RecentFeedback> = []
    for (const [buildId, notes] of Object.entries(demoState.buildFeedback)) {
      const build = findVisibleBuild(request, buildId)
      if (!build) continue
      const project = demoState.projects.find((p) => p.id === build.project_id)
      for (const note of notes ?? []) {
        if (note.created_at < since) continue
        feedback.push({
          feedback: note,
          project_id: build.project_id,
          project_name: project?.name ?? 'App',
          build_number: build.build_number,
        })
      }
    }
    feedback.sort((a, b) => b.feedback.created_at - a.feedback.created_at)
    return HttpResponse.json({ feedback })
  }),

  demoApi.createDeviceRegistration(async ({ params, request }) => {
    await demoDelay(300)
    const body = await parseBody(request, registrationSchema)
    const id = `devreg-demo-${crypto.randomUUID().slice(0, 8)}`
    const registration = {
      id,
      pipeline_id: String(params.pipeline_id),
      state: 'pending' as const,
      device_name: body.device_name ?? null,
      profile_url: `${globalThis.location.origin}/install/register-device/demo/profile.mobileconfig`,
      created_at: ago(0),
      expires_at: ago(-15 * 60),
    }
    demoState.deviceRegistrations.set(id, { registration, polls: 0 })
    return HttpResponse.json(registration)
  }),

  demoApi.getDeviceRegistration(({ params }) => {
    const entry = demoState.deviceRegistrations.get(
      String(params.registration_id),
    )
    if (!entry) return demoNotFound('Registration')
    entry.polls += 1
    // The demo phone "installs" the profile after a few seconds.
    if (entry.polls > 2) {
      entry.registration = {
        ...entry.registration,
        state: 'registered',
        device_name: entry.registration.device_name ?? 'Taylor’s iPhone',
        profile_url: null,
      }
    }
    return HttpResponse.json(entry.registration)
  }),
]
