import { HttpResponse } from 'msw'
import * as z from 'zod'
import type { UserRole } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { ago } from '../seed'
import { demoState, type DemoMcpOAuthRequest } from '../state'
import {
  checkAbilityEscalation,
  demoDelay,
  demoError,
  grantableAbilities,
  issueDemoToken,
} from './helpers'

function findRequest(id: string): DemoMcpOAuthRequest | undefined {
  return demoState.mcpOAuthRequests.find(
    (candidate) => candidate.request === id,
  )
}

function summary(found: DemoMcpOAuthRequest, role: UserRole) {
  const { request: _request, state: _state, ...rest } = found
  const available = grantableAbilities(role)
  return {
    ...rest,
    requested_abilities: rest.requested_abilities.filter((ability) =>
      available.includes(ability),
    ),
    role,
    available_abilities: available,
  }
}

function withParams(uri: string, params: Record<string, string>): string {
  const url = new URL(uri)
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.append(name, value)
  }
  return url.toString()
}

function notFound() {
  return demoError(
    'No app is waiting to connect with this link. Connect the app again.',
    'not_found',
    404,
  )
}

function notPending() {
  return demoError(
    'This request was already approved, denied or expired.',
    'mcp_oauth_not_pending',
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
  approval_abilities: z
    .array(z.enum(['build', 'release_operate', 'release_manage', 'manage']))
    .optional(),
})

const ISSUER = 'https://oore.example.com'

export const mcpOAuthHandlers = [
  demoApi.getMcpOauthRequest(async ({ params, request }) => {
    await demoDelay(150)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const found = findRequest(String(params.request))
    if (!found) return notFound()
    return HttpResponse.json(
      summary(found, getDemoPersonaFromRequest(request).role),
    )
  }),

  demoApi.approveMcpOauthRequest(async ({ params, request }) => {
    await demoDelay(250)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const found = findRequest(String(params.request))
    if (!found) return notFound()
    if (found.status !== 'pending') return notPending()
    const body = approveBody.parse(await request.json().catch(() => ({})))
    const escalated = checkAbilityEscalation(
      body.abilities,
      grantableAbilities(persona.role),
    )
    if (escalated) return escalated
    // The demo client trades its code at once.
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
    return HttpResponse.json({
      status: 'approved' as const,
      redirect_to: withParams(found.redirect_uri, {
        code: 'demo-code',
        state: found.state,
        iss: ISSUER,
      }),
    })
  }),

  demoApi.denyMcpOauthRequest(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const found = findRequest(String(params.request))
    if (!found) return notFound()
    if (found.status !== 'pending') return notPending()
    found.status = 'denied'
    return HttpResponse.json({
      status: 'denied' as const,
      redirect_to: withParams(found.redirect_uri, {
        error: 'access_denied',
        error_description: 'The person denied access',
        state: found.state,
        iss: ISSUER,
      }),
    })
  }),
]
