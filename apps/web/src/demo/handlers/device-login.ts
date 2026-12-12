import * as z from 'zod'
import type { UserRole } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { ago } from '../seed'
import { demoState, type DemoDeviceLogin } from '../state'
import {
  checkAbilityEscalation,
  demoError,
  grantableAbilities,
  instanceOnly,
  issueDemoToken,
  json,
} from './helpers'

const norm = (code: string) => code.replace(/[^a-z]/gi, '').toUpperCase()
const findReq = (code: string) =>
  demoState.deviceLogins.find((c) => norm(c.user_code) === norm(code))
const summary = (req: DemoDeviceLogin, role: UserRole) => ({
  ...req,
  role,
  available_abilities: grantableAbilities(role),
})
const notFound = () =>
  demoError(
    'No sign-in request has this code. Check the code on the device.',
    'not_found',
    404,
  )
const notPending = () =>
  demoError(
    'This code was already approved, denied or expired.',
    'device_login_not_pending',
    409,
  )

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
  demoApi.getDeviceLogin(
    instanceOnly('api_tokens:write', 150, ({ params, request }) => {
      const found = findReq(String(params.user_code))
      return found
        ? json(summary(found, getDemoPersonaFromRequest(request).role))
        : notFound()
    }),
  ),

  demoApi.approveDeviceLogin(
    instanceOnly('api_tokens:write', 250, async ({ params, request }) => {
      const persona = getDemoPersonaFromRequest(request)
      const found = findReq(String(params.user_code))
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
      return json(summary(found, persona.role))
    }),
  ),

  demoApi.denyDeviceLogin(
    instanceOnly('api_tokens:write', 200, ({ params, request }) => {
      const found = findReq(String(params.user_code))
      if (!found) return notFound()
      if (found.status !== 'pending') return notPending()
      found.status = 'denied'
      return json(summary(found, getDemoPersonaFromRequest(request).role))
    }),
  ),
]
