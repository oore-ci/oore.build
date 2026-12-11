import { HttpResponse } from 'msw'
import * as z from 'zod'
import type { UserRole } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { ago } from '../seed'
import { demoState, type DemoDeviceLogin } from '../state'
import {
  checkAbilityEscalation,
  demoDelay,
  demoError,
  grantableAbilities,
  issueDemoToken,
} from './helpers'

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
  return demoError(
    'No sign-in request has this code. Check the code on the device.',
    'not_found',
    404,
  )
}

function notPending() {
  return demoError(
    'This code was already approved, denied or expired.',
    'device_login_not_pending',
    409,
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
    await demoDelay(150)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const found = findRequest(String(params.user_code))
    if (!found) return notFound()
    return HttpResponse.json(
      summary(found, getDemoPersonaFromRequest(request).role),
    )
  }),

  demoApi.approveDeviceLogin(async ({ params, request }) => {
    await demoDelay(250)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const found = findRequest(String(params.user_code))
    if (!found) return notFound()
    if (found.status !== 'pending') return notPending()
    const body = approveBody.parse(await request.json().catch(() => ({})))
    const escalated = checkAbilityEscalation(
      body.abilities,
      grantableAbilities(persona.role),
    )
    if (escalated) return escalated
    found.status = 'approved'
    issueDemoToken({
      id: `token-demo-device-${Date.now()}`,
      name: found.client_name,
      role: persona.role,
      createdBy: persona.userId,
      createdByEmail: persona.email,
      expiresAt: body.expires_at ?? ago(-90 * 86400),
      abilities: body.abilities,
      projectIds: body.project_ids,
    })
    return HttpResponse.json(summary(found, persona.role))
  }),

  demoApi.denyDeviceLogin(async ({ params, request }) => {
    await demoDelay(200)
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
