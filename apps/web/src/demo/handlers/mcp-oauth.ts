import * as z from 'zod'
import type { UserRole } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { ago } from '../seed'
import { demoState, type DemoMcpOAuthRequest } from '../state'
import {
  checkAbilityEscalation,
  demoError,
  grantableAbilities,
  instanceOnly,
  issueDemoToken,
  json,
} from './helpers'

const ISSUER = 'https://oore.example.com'
const approveBody = z.object({
  abilities: z
    .array(
      z.enum(['read', 'build', 'release_operate', 'release_manage', 'manage']),
    )
    .optional(),
  project_ids: z.array(z.string()).optional(),
  expires_at: z.number().optional(),
  approval_abilities: z
    .array(z.enum(['build', 'release_operate', 'release_manage', 'manage']))
    .optional(),
})

const findReq = (id: string) =>
  demoState.mcpOAuthRequests.find((c) => c.request === id)
const notFound = () =>
  demoError(
    'No app is waiting to connect with this link. Connect the app again.',
    'not_found',
    404,
  )
const notPending = () =>
  demoError(
    'This request was already approved, denied or expired.',
    'mcp_oauth_not_pending',
    409,
  )

function withParams(uri: string, params: Record<string, string>): string {
  const url = new URL(uri)
  for (const [k, v] of Object.entries(params)) url.searchParams.append(k, v)
  return url.toString()
}

function summary(found: DemoMcpOAuthRequest, role: UserRole) {
  const { request: _r, state: _s, ...rest } = found
  const available = grantableAbilities(role)
  return {
    ...rest,
    requested_abilities: rest.requested_abilities.filter((a) =>
      available.includes(a),
    ),
    role,
    available_abilities: available,
  }
}

export const mcpOAuthHandlers = [
  demoApi.getMcpOauthRequest(
    instanceOnly('api_tokens:write', 150, ({ params, request }) => {
      const found = findReq(String(params.request))
      return found
        ? json(summary(found, getDemoPersonaFromRequest(request).role))
        : notFound()
    }),
  ),

  demoApi.approveMcpOauthRequest(
    instanceOnly('api_tokens:write', 250, async ({ params, request }) => {
      const persona = getDemoPersonaFromRequest(request)
      const found = findReq(String(params.request))
      if (!found) return notFound()
      if (found.status !== 'pending') return notPending()
      const body = approveBody.parse(await request.json().catch(() => ({})))
      const escalated = checkAbilityEscalation(
        body.abilities,
        grantableAbilities(persona.role),
      )
      if (escalated) return escalated
      found.status = 'consumed'
      issueDemoToken({
        id: `token-demo-mcp-${Date.now()}`,
        name: `${found.client_name} (MCP)`,
        role: persona.role,
        createdBy: persona.userId,
        createdByEmail: persona.email,
        expiresAt: body.expires_at ?? ago(-90 * 86400),
        abilities: body.abilities,
        approvalAbilities: body.approval_abilities,
        projectIds: body.project_ids,
      })
      return json({
        status: 'approved' as const,
        redirect_to: withParams(found.redirect_uri, {
          code: 'demo-code',
          state: found.state,
          iss: ISSUER,
        }),
      })
    }),
  ),

  demoApi.denyMcpOauthRequest(
    instanceOnly('api_tokens:write', 200, ({ params }) => {
      const found = findReq(String(params.request))
      if (!found) return notFound()
      if (found.status !== 'pending') return notPending()
      found.status = 'denied'
      return json({
        status: 'denied' as const,
        redirect_to: withParams(found.redirect_uri, {
          error: 'access_denied',
          error_description: 'The person denied access',
          state: found.state,
          iss: ISSUER,
        }),
      })
    }),
  ),
]
