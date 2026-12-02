import { HttpResponse, delay } from 'msw'
import * as z from 'zod'
import type { TokenAbility, UserRole } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { ago } from '../seed'
import { demoState, type DemoMcpOAuthRequest } from '../state'

const ALL_ABILITIES: Array<TokenAbility> = [
  'read',
  'build',
  'release_operate',
  'release_manage',
  'manage',
]

/** What each role may give a token, as the daemon decides it. */
function grantableAbilities(role: UserRole): Array<TokenAbility> {
  if (role === 'owner' || role === 'admin') return ALL_ABILITIES
  if (role === 'developer')
    return ['read', 'build', 'release_operate', 'manage']
  return ['read']
}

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
  return HttpResponse.json(
    {
      error:
        'No app is waiting to connect with this link. Connect the app again.',
      code: 'not_found',
    },
    { status: 404 },
  )
}

function notPending() {
  return HttpResponse.json(
    {
      error: 'This request was already approved, denied or expired.',
      code: 'mcp_oauth_not_pending',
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
  approval_abilities: z
    .array(z.enum(['build', 'release_operate', 'release_manage', 'manage']))
    .optional(),
})

const ISSUER = 'https://oore.example.com'

export const mcpOAuthHandlers = [
  demoApi.getMcpOauthRequest(async ({ params, request }) => {
    await delay(150)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const found = findRequest(String(params.request))
    if (!found) return notFound()
    return HttpResponse.json(
      summary(found, getDemoPersonaFromRequest(request).role),
    )
  }),

  demoApi.approveMcpOauthRequest(async ({ params, request }) => {
    await delay(250)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const found = findRequest(String(params.request))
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
    // The demo client trades its code at once.
    found.status = 'consumed'
    const id = `token-demo-mcp-${Date.now()}`
    demoState.apiTokens.unshift({
      id,
      name: `${found.client_name} (MCP)`,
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
      approval_abilities: (body.approval_abilities ?? []).filter((ability) =>
        abilities.includes(ability),
      ),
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
    await delay(200)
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
