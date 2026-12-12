import { demoApi } from './api'
import * as z from 'zod'
import { getDemoPersonaFromRequest } from '../personas'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  demoNotFound,
  instanceOnly,
  issueDemoToken,
  json,
  matchesQuery,
  paginate,
  parseBody,
} from './helpers'

const createApiTokenSchema = z.object({
  name: z.string(),
  role: z.enum(['owner', 'admin', 'developer', 'qa_viewer']),
  expires_at: z.number().optional(),
  abilities: z
    .array(
      z.enum(['read', 'build', 'release_operate', 'release_manage', 'manage']),
    )
    .optional(),
  project_ids: z.array(z.string()).optional(),
  service_account_id: z.string().optional(),
  approval_abilities: z
    .array(z.enum(['build', 'release_operate', 'release_manage', 'manage']))
    .optional(),
})

const tokenStatus = (t: (typeof demoState.apiTokens)[number]) =>
  t.is_revoked ? 'revoked' : t.is_expired ? 'expired' : 'active'

export const apiTokenHandlers = [
  demoApi.listApiTokens(async ({ request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    if (persona.role === 'qa_viewer') {
      return demoError(
        'You do not have permission to access this resource.',
        'forbidden',
        403,
      )
    }
    const visible =
      persona.role === 'owner' || persona.role === 'admin'
        ? demoState.apiTokens
        : demoState.apiTokens.filter((t) => t.created_by === persona.userId)
    const sp = new URL(request.url).searchParams
    const query = sp.get('q')
    const sort = sp.get('sort') ?? 'created_at'
    const dir = sp.get('direction') === 'asc' ? 1 : -1
    const tokens = visible
      .filter((t) =>
        matchesQuery(query, [
          t.name,
          t.prefix,
          t.role,
          t.created_by_email,
          tokenStatus(t),
        ]),
      )
      .sort((l, r) => {
        const cmp =
          sort === 'name'
            ? l.name.localeCompare(r.name)
            : sort === 'role'
              ? l.role.localeCompare(r.role)
              : sort === 'status'
                ? tokenStatus(l).localeCompare(tokenStatus(r))
                : sort === 'last_used_at'
                  ? (l.last_used_at ?? 0) - (r.last_used_at ?? 0)
                  : l.created_at - r.created_at
        return dir * cmp
      })
    const page = paginate(tokens, sp, 20, 100)
    return json({ tokens: page.items, total: page.total })
  }),

  demoApi.createApiToken(
    instanceOnly('api_tokens:write', 200, async ({ request }) => {
      const persona = getDemoPersonaFromRequest(request)
      const body = await parseBody(request, createApiTokenSchema)
      const svc = body.service_account_id
        ? demoState.users.find(
            (u) => u.id === body.service_account_id && u.kind === 'service',
          )
        : undefined
      if (body.service_account_id && !svc) {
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
        createdBy: svc?.id ?? persona.userId,
        createdByEmail: svc?.display_name ?? persona.email,
        serviceAccount: Boolean(svc),
        issuedByEmail: svc ? persona.email : undefined,
        expiresAt: body.expires_at ?? null,
        abilities: body.abilities,
        approvalAbilities: body.approval_abilities ?? [],
        projectIds: body.project_ids,
      })
      return json({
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
  ),

  demoApi.revokeApiToken(
    instanceOnly('api_tokens:delete', 150, ({ params, request }) => {
      const persona = getDemoPersonaFromRequest(request)
      const token = demoState.apiTokens.find((c) => c.id === params.token_id)
      if (!token) return demoNotFound('Token')
      if (persona.role === 'developer' && token.created_by !== persona.userId) {
        return demoError(
          'You do not have permission to revoke this token.',
          'forbidden',
          403,
        )
      }
      token.is_revoked = true
      return json({ revoked: true })
    }),
  ),
]
