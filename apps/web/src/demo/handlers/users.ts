import { demoApi } from './api'
import { HttpResponse } from 'msw'
import * as z from 'zod'
import { ago } from '../seed'
import { getDemoPersonaFromRequest } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  demoNotFound,
  paginate,
  parseBody,
} from './helpers'

const roleSchema = z.enum(['owner', 'admin', 'developer', 'qa_viewer'])
const inviteUserSchema = z.object({ email: z.string(), role: roleSchema })
const serviceAccountSchema = z.object({
  name: z.string().trim().min(1).max(64),
  role: z.enum(['admin', 'developer', 'qa_viewer']),
})
const updateRoleSchema = z.object({ role: roleSchema })

function requireAdmin(request: Request): Response | null {
  const { role } = getDemoPersonaFromRequest(request)
  if (role === 'owner' || role === 'admin') return null
  return demoError(
    'You do not have permission to access this resource.',
    'forbidden',
    403,
  )
}

export const userHandlers = [
  demoApi.listUsers(async ({ request }) => {
    await demoDelay(150)
    const forbidden = requireAdmin(request)
    if (forbidden) return forbidden
    const url = new URL(request.url)
    const query = url.searchParams.get('q')?.toLowerCase()
    const sort = url.searchParams.get('sort') ?? 'created_at'
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1
    const kind = url.searchParams.get('kind')
    const sortValue = (user: (typeof demoState.users)[number]) =>
      sort === 'email'
        ? user.email
        : sort === 'role'
          ? user.role
          : sort === 'status'
            ? user.status
            : user.created_at
    const users = demoState.users
      .filter((user) => (kind ? (user.kind ?? 'person') === kind : true))
      .filter((user) =>
        query
          ? [user.email, user.display_name, user.role, user.status]
              .filter(Boolean)
              .some((value) => value?.toLowerCase().includes(query))
          : true,
      )
      .slice()
      .sort(
        (left, right) =>
          direction *
          String(sortValue(left)).localeCompare(String(sortValue(right))),
      )
    const page = paginate(users, url.searchParams, 20, 100)
    return HttpResponse.json({
      users: page.items,
      total: page.total,
    })
  }),

  demoApi.inviteUser(async ({ request }) => {
    await demoDelay(300)
    const forbidden = requireDemoInstancePermission(request, 'users:invite')
    if (forbidden) return forbidden
    const body = await parseBody(request, inviteUserSchema)
    const user = {
      id: `usr-demo-new-${crypto.randomUUID().slice(0, 8)}`,
      email: body.email,
      role: body.role,
      status: 'invited' as const,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.users.push(user)
    return HttpResponse.json({ user }, { status: 201 })
  }),

  demoApi.createServiceAccount(async ({ request }) => {
    await demoDelay(300)
    const forbidden = requireAdmin(request)
    if (forbidden) return forbidden
    const body = await parseBody(request, serviceAccountSchema)
    if (
      demoState.users.some(
        (user) =>
          user.kind === 'service' &&
          user.display_name?.toLowerCase() === body.name.toLowerCase(),
      )
    ) {
      return demoError(
        `A service account named ${body.name} already exists`,
        'service_account_exists',
        409,
      )
    }
    const id = `usr-demo-svc-${crypto.randomUUID().slice(0, 8)}`
    const user = {
      id,
      email: `service-account+${id}@oore.invalid`,
      display_name: body.name,
      role: body.role,
      status: 'active' as const,
      kind: 'service' as const,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.users.push(user)
    return HttpResponse.json({ user }, { status: 201 })
  }),

  demoApi.updateUserRole(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(request, 'users:write')
    if (forbidden) return forbidden
    const body = await parseBody(request, updateRoleSchema)
    const user = demoState.users.find(
      (candidate) => candidate.id === params.user_id,
    )
    if (!user) return demoNotFound('User')
    user.role = body.role
    user.updated_at = ago(0)
    return HttpResponse.json({ user })
  }),

  demoApi.reEnableUser(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(request, 'users:enable')
    if (forbidden) return forbidden
    const user = demoState.users.find(
      (candidate) => candidate.id === params.user_id,
    )
    if (!user) return demoNotFound('User')
    user.status = 'active'
    user.updated_at = ago(0)
    return HttpResponse.json({ user })
  }),

  demoApi.deleteUser(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(request, 'users:delete')
    if (forbidden) return forbidden
    const index = demoState.users.findIndex(
      (candidate) => candidate.id === params.user_id,
    )
    if (index < 0) return demoNotFound('User')
    // Like the daemon: the account is switched off, not removed, so it can
    // be enabled again.
    const user = demoState.users[index]
    user.status = 'disabled'
    user.updated_at = ago(0)
    return HttpResponse.json({ ok: true })
  }),
]
