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
import {
  demoDelay,
  demoNotFound,
  findVisibleBuild,
  json,
  parseBody,
  uid,
} from './helpers'

const DAY = 86_400
const groupSchema = z.object({
  name: z.string(),
  member_user_ids: z.array(z.string()),
})
const regSchema = z.object({ device_name: z.string().nullish() })

const members = (ids: Array<string>): Array<TesterGroupMember> =>
  ids.flatMap((id) => {
    const u = demoState.users.find((c) => c.id === id)
    return u ? [{ user_id: u.id, email: u.email, name: u.display_name }] : []
  })

/** What retention will do with a build, for the build page. */
export function demoRetention(buildId: string): BuildRetention {
  const live = demoState.releases.some(
    (r) =>
      r.build_id === buildId &&
      ['rolling', 'paused', 'in_review', 'complete'].includes(r.state),
  )
  const b = demoState.builds.find((c) => c.id === buildId)
  return {
    kept: false,
    kept_by_release: live,
    kept_by_status: false,
    expires_at: live ? null : (b?.created_at ?? ago(0)) + 30 * DAY,
  }
}

export const testerHandlers = [
  demoApi.listTesterGroups(async () => {
    await demoDelay(120)
    return json({ groups: [...demoState.testerGroups.values()] })
  }),

  demoApi.createTesterGroup(async ({ request }) => {
    const body = await parseBody(request, groupSchema)
    const now = ago(0)
    const group: TesterGroup = {
      id: uid('tg-demo'),
      name: body.name,
      members: members(body.member_user_ids),
      created_at: now,
      updated_at: now,
    }
    demoState.testerGroups.set(group.id, group)
    return json(group)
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
    return json(group)
  }),

  demoApi.deleteTesterGroup(({ params }) => {
    demoState.testerGroups.delete(String(params.group_id))
    return new HttpResponse(null, { status: 204 })
  }),

  demoApi.listRecentFeedback(async ({ request }) => {
    await demoDelay(150)
    const since = ago(
      Number(new URL(request.url).searchParams.get('days') ?? 7) * DAY,
    )
    const feedback: Array<RecentFeedback> = []
    for (const [buildId, notes] of Object.entries(demoState.buildFeedback)) {
      const b = findVisibleBuild(request, buildId)
      if (!b) continue
      const project_name =
        demoState.projects.find((p) => p.id === b.project_id)?.name ?? 'App'
      for (const note of notes ?? []) {
        if (note.created_at >= since) {
          feedback.push({
            feedback: note,
            project_id: b.project_id,
            project_name,
            build_number: b.build_number,
          })
        }
      }
    }
    return json({
      feedback: feedback.sort(
        (a, b) => b.feedback.created_at - a.feedback.created_at,
      ),
    })
  }),

  demoApi.createDeviceRegistration(async ({ params, request }) => {
    await demoDelay(300)
    const body = await parseBody(request, regSchema)
    const id = uid('devreg-demo')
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
    return json(registration)
  }),

  demoApi.getDeviceRegistration(({ params }) => {
    const entry = demoState.deviceRegistrations.get(
      String(params.registration_id),
    )
    if (!entry) return demoNotFound('Registration')
    if (++entry.polls > 2) {
      entry.registration = {
        ...entry.registration,
        state: 'registered',
        device_name: entry.registration.device_name ?? 'Taylor’s iPhone',
        profile_url: null,
      }
    }
    return json(entry.registration)
  }),
]
