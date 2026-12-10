import { demoApi } from './api'
import { HttpResponse, delay } from 'msw'
import * as z from 'zod'
import { getDemoPersonaFromRequest } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { demoState } from '../state'
import { demoError, demoNotFound, issueDemoToken, paginate } from './helpers'

function tokenStatus(token: (typeof demoState.apiTokens)[number]) {
  if (token.is_revoked) return 'revoked'
  if (token.is_expired) return 'expired'
  return 'active'
}

export const apiTokenHandlers = [
  demoApi.listApiTokens(async ({ request }) => {
    await delay(150)
    const persona = getDemoPersonaFromRequest(request)
    if (persona.role === 'qa_viewer') {
      return demoError(
        'You do not have permission to access this resource.',
        'forbidden',
        403,
      )
    }

    const visibleTokens =
      persona.role === 'owner' || persona.role === 'admin'
        ? demoState.apiTokens
        : demoState.apiTokens.filter(
            (token) => token.created_by === persona.userId,
          )
    const url = new URL(request.url)
    const query = url.searchParams.get('q')?.toLowerCase()
    const sort = url.searchParams.get('sort') ?? 'created_at'
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1
    const tokens = visibleTokens
      .filter((token) =>
        query
          ? [
              token.name,
              token.prefix,
              token.role,
              token.created_by_email,
              tokenStatus(token),
            ].some((value) => value.toLowerCase().includes(query))
          : true,
      )
      .slice()
      .sort((left, right) => {
        const result =
          sort === 'name'
            ? left.name.localeCompare(right.name)
            : sort === 'role'
              ? left.role.localeCompare(right.role)
              : sort === 'status'
                ? tokenStatus(left).localeCompare(tokenStatus(right))
                : sort === 'last_used_at'
                  ? (left.last_used_at ?? 0) - (right.last_used_at ?? 0)
                  : left.created_at - right.created_at
        return direction * result
      })
    const page = paginate(tokens, url.searchParams, 20, 100)
    return HttpResponse.json({
      tokens: page.items,
      total: page.total,
    })
  }),

  demoApi.createApiToken(async ({ request }) => {
    await delay(200)
    const forbidden = requireDemoInstancePermission(request, 'api_tokens:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const body = z
      .object({
        name: z.string(),
        role: z.enum(['owner', 'admin', 'developer', 'qa_viewer']),
        expires_at: z.number().optional(),
        abilities: z
          .array(
            z.enum([
              'read',
              'build',
              'release_operate',
              'release_manage',
              'manage',
            ]),
          )
          .optional(),
        project_ids: z.array(z.string()).optional(),
        service_account_id: z.string().optional(),
        approval_abilities: z
          .array(
            z.enum(['build', 'release_operate', 'release_manage', 'manage']),
          )
          .optional(),
      })
      .parse(await request.json())
    const serviceAccount = body.service_account_id
      ? demoState.users.find(
          (user) =>
            user.id === body.service_account_id && user.kind === 'service',
        )
      : undefined
    if (body.service_account_id && !serviceAccount) {
      return demoError(
        'Service account not found',
        'service_account_not_found',
        404,
      )
    }
    if (
      persona.role === 'developer' &&
      body.role !== 'developer' &&
      body.role !== 'qa_viewer'
    ) {
      return demoError(
        'You cannot create a token with a higher role.',
        'forbidden',
        403,
      )
    }
    const token = issueDemoToken({
      id: `token-demo-new-${Date.now()}`,
      name: body.name,
      role: body.role,
      createdBy: serviceAccount?.id ?? persona.userId,
      createdByEmail: serviceAccount?.display_name ?? persona.email,
      serviceAccount: Boolean(serviceAccount),
      issuedByEmail: serviceAccount ? persona.email : undefined,
      expiresAt: body.expires_at ?? null,
      abilities: body.abilities,
      approvalAbilities: body.approval_abilities ?? [],
      projectIds: body.project_ids,
    })
    return HttpResponse.json({
      id: token.id,
      name: token.name,
      prefix: token.prefix,
      role: token.role,
      created_at: token.created_at,
      expires_at: token.expires_at,
      abilities: token.abilities,
      approval_abilities: token.approval_abilities,
      project_ids: token.project_ids,
      token: `oore_demo_${crypto.randomUUID().replaceAll('-', '')}`,
    })
  }),

  demoApi.revokeApiToken(async ({ params, request }) => {
    await delay(150)
    const forbidden = requireDemoInstancePermission(
      request,
      'api_tokens:delete',
    )
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const token = demoState.apiTokens.find(
      (candidate) => candidate.id === params.token_id,
    )
    if (!token) return demoNotFound('Token')
    if (persona.role === 'developer' && token.created_by !== persona.userId) {
      return demoError(
        'You do not have permission to revoke this token.',
        'forbidden',
        403,
      )
    }
    token.is_revoked = true
    return HttpResponse.json({ revoked: true })
  }),
]
