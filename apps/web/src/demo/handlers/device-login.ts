import { HttpResponse, delay } from 'msw'
import * as z from 'zod'
import type { TokenAbility, UserRole } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { ago } from '../seed'
import { demoState, type DemoDeviceLogin } from '../state'

const ALL_ABILITIES: Array<TokenAbility> = [
  'read',
  'build',
  'release_operate',
  'release_manage',
  'manage',
]

/** What each role may give a device token, as the daemon decides it. */
function grantableAbilities(role: UserRole): Array<TokenAbility> {
  if (role === 'owner' || role === 'admin') return ALL_ABILITIES
  if (role === 'developer')
    return ['read', 'build', 'release_operate', 'manage']
  return ['read']
}

function normalize(code: string): string {
  return code.replace(/[^a-z]/gi, '').toUpperCase()
}

function findRequest(code: string): DemoDeviceLogin | undefined {
  return demoState.deviceLogins.find(
    (candidate) => normalize(candidate.user_code) === normalize(code),
  )
}

function summary(request: DemoDeviceLogin, role: UserRole) {
  return {
    ...request,
    role,
    available_abilities: grantableAbilities(role),
  }
}

function notFound() {
  return HttpResponse.json(
    {
      error: 'No sign-in request has this code. Check the code on the device.',
      code: 'not_found',
    },
    { status: 404 },
  )
}

function notPending() {
  return HttpResponse.json(
    {
      error: 'This code was already approved, denied or expired.',
      code: 'device_login_not_pending',
    },
    { status: 409 },
  )
}

const approveBody = z.object({
  abilities: z
    .array(
      z.enum(['read', 'build', 'release_operate', 'release_manage', 'manage']),
    )
    .optional(),
  project_ids: z.array(z.string()).optional(),
  expires_at: z.number().optional(),
})

export const deviceLoginHandlers = [
  demoApi.getDeviceLogin(async ({ params, request }) => {
    await delay(150)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const found = findRequest(String(params.user_code))
    if (!found) return notFound()
    return HttpResponse.json(
      summary(found, getDemoPersonaFromRequest(request).role),
    )
  }),

  demoApi.approveDeviceLogin(async ({ params, request }) => {
    await delay(250)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const found = findRequest(String(params.user_code))
    if (!found) return notFound()
    if (found.status !== 'pending') return notPending()
    const body = approveBody.parse(await request.json().catch(() => ({})))
    const allowed = grantableAbilities(persona.role)
    const extra = body.abilities?.find((ability) => !allowed.includes(ability))
    if (extra) {
      return HttpResponse.json(
        {
          error: `Your role cannot give the '${extra}' ability, because it does not hold it`,
          code: 'ability_escalation',
        },
        { status: 403 },
      )
    }
    const abilities = [
      ...new Set<TokenAbility>([
        'read',
        ...(body.abilities ?? ['read', 'build']),
      ]),
    ]
    found.status = 'approved'
    const id = `token-demo-device-${Date.now()}`
    demoState.apiTokens.unshift({
      id,
      name: found.client_name,
      prefix: `oore_${id.slice(-8)}`,
      role: persona.role,
      created_by: persona.userId,
      created_by_email: persona.email,
      created_at: ago(0),
      expires_at: body.expires_at ?? ago(-90 * 86400),
      last_used_at: null,
      is_expired: false,
      is_revoked: false,
      abilities,
      abilities_chosen: true,
      project_ids: body.project_ids ?? [],
    })
    return HttpResponse.json(summary(found, persona.role))
  }),

  demoApi.denyDeviceLogin(async ({ params, request }) => {
    await delay(200)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const found = findRequest(String(params.user_code))
    if (!found) return notFound()
    if (found.status !== 'pending') return notPending()
    found.status = 'denied'
    return HttpResponse.json(
      summary(found, getDemoPersonaFromRequest(request).role),
    )
  }),
]
