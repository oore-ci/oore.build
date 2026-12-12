import { HttpResponse, delay } from 'msw'
import * as z from 'zod'
import type {
  ApiTokenSummary,
  Build,
  IntegrationRepository,
  TokenAbility,
  UserRole,
} from '@oore/client/models'
import {
  requireDemoInstancePermission,
  requireDemoProjectPermission,
} from '../authorization'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { ago } from '../seed'
import { demoState } from '../state'

export interface DemoCtx {
  params: Record<string, string | ReadonlyArray<string> | undefined>
  request: Request
}

export const nowEpoch = (): number => Math.floor(Date.now() / 1000)

export const demoDelay = (ms: number): Promise<void> =>
  'window' in globalThis ? delay(ms) : Promise.resolve()

export const json = (
  body: Parameters<typeof HttpResponse.json>[0],
  status?: number,
): Response => HttpResponse.json(body, status ? { status } : undefined)

export const uid = (prefix: string): string =>
  `${prefix}-${crypto.randomUUID().slice(0, 8)}`

export const demoError = (
  error: string,
  code: string,
  status = 400,
): Response => json({ error, code }, status)

export const demoNotFound = (entity: string, code = 'not_found'): Response =>
  demoError(`${entity} not found`, code, 404)

export function paginate<Item>(
  items: Array<Item>,
  searchParams: URLSearchParams,
  defaultLimit = 50,
  maxLimit = 200,
) {
  const limit = Math.min(
    Math.max(Number(searchParams.get('limit')) || defaultLimit, 1),
    maxLimit,
  )
  const offset = Math.max(Number(searchParams.get('offset')) || 0, 0)
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  }
}

export const matchesQuery = (
  query: string | null | undefined,
  fields: Array<string | null | undefined>,
): boolean => {
  const q = query?.trim().toLowerCase()
  return !q || fields.some((v) => v?.toLowerCase().includes(q))
}

export const pipelineProjectId = (pipelineId: string): string | null =>
  demoState.pipelines.find((p) => p.id === pipelineId)?.project_id ?? null

export const requireProjectRead = (
  request: Request,
  projectId: string,
): Response | null =>
  getDemoProjectRole(getDemoPersonaFromRequest(request), projectId)
    ? null
    : demoNotFound('Project')

export function requirePipelinePermission(
  request: Request,
  pipelineId: string,
  permission: string,
): Response | null {
  const projectId = pipelineProjectId(pipelineId)
  return projectId
    ? requireDemoProjectPermission(request, projectId, permission)
    : demoNotFound('Pipeline')
}

export function findVisibleBuild(
  request: Request,
  buildId: string,
): Build | null {
  const build = demoState.builds.find((c) => c.id === buildId)
  if (!build) return null
  return getDemoProjectRole(
    getDemoPersonaFromRequest(request),
    build.project_id,
  )
    ? build
    : null
}

export function requireBuildPermission(
  request: Request,
  buildId: string,
  permission: string,
): { build: Build } | { denied: Response } {
  const build = demoState.builds.find((c) => c.id === buildId)
  if (!build) return { denied: demoNotFound('Build') }
  const denied = requireDemoProjectPermission(
    request,
    build.project_id,
    permission,
  )
  return denied ? { denied } : { build }
}

export const instanceOnly =
  (
    permission: string,
    ms: number,
    fn: (ctx: DemoCtx) => Response | Promise<Response>,
  ) =>
  async (ctx: DemoCtx): Promise<Response> => {
    await demoDelay(ms)
    return requireDemoInstancePermission(ctx.request, permission) ?? fn(ctx)
  }

export const projectOnly =
  (
    permission: string,
    ms: number,
    fn: (ctx: DemoCtx, projectId: string) => Response | Promise<Response>,
  ) =>
  async (ctx: DemoCtx): Promise<Response> => {
    await demoDelay(ms)
    const projectId = String(ctx.params.project_id)
    return (
      requireDemoProjectPermission(ctx.request, projectId, permission) ??
      fn(ctx, projectId)
    )
  }

export const projectRead =
  (
    ms: number,
    fn: (ctx: DemoCtx, projectId: string) => Response | Promise<Response>,
  ) =>
  async (ctx: DemoCtx): Promise<Response> => {
    await demoDelay(ms)
    const projectId = String(ctx.params.project_id)
    return requireProjectRead(ctx.request, projectId) ?? fn(ctx, projectId)
  }

export const pipelineOnly =
  (
    permission: string,
    ms: number,
    fn: (ctx: DemoCtx, pipelineId: string) => Response | Promise<Response>,
  ) =>
  async (ctx: DemoCtx): Promise<Response> => {
    await demoDelay(ms)
    const pipelineId = String(ctx.params.pipeline_id)
    return (
      requirePipelinePermission(ctx.request, pipelineId, permission) ??
      fn(ctx, pipelineId)
    )
  }

export const buildOnly =
  (
    permission: string,
    ms: number,
    fn: (ctx: DemoCtx, build: Build) => Response | Promise<Response>,
  ) =>
  async (ctx: DemoCtx): Promise<Response> => {
    await demoDelay(ms)
    const access = requireBuildPermission(
      ctx.request,
      String(ctx.params.build_id),
      permission,
    )
    return 'denied' in access ? access.denied : fn(ctx, access.build)
  }

export const nextBuildNumber = (projectId: string, floor = 0): number =>
  Math.max(
    floor,
    ...demoState.builds
      .filter((c) => c.project_id === projectId)
      .map((c) => c.build_number),
  ) + 1

export async function parseBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.output<Schema>> {
  return schema.parse(await request.json())
}

export async function safeParseBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  code = 'invalid_input',
  message?: string,
): Promise<{ data: z.output<Schema> } | { error: Response }> {
  const parsed = schema.safeParse(await request.json())
  return parsed.success
    ? { data: parsed.data }
    : { error: demoError(message ?? parsed.error.issues[0].message, code) }
}

export function findRepository(
  repositoryId: string,
): IntegrationRepository | undefined {
  for (const repos of Object.values(demoState.repositories)) {
    const repo = repos?.find(({ id }) => id === repositoryId)
    if (repo) return repo
  }
  return undefined
}

export function deleteBuildsFor(predicate: (build: Build) => boolean): void {
  const kept: Array<Build> = []
  for (const build of demoState.builds) {
    if (predicate(build)) {
      delete demoState.buildEvents[build.id]
      delete demoState.buildLogs[build.id]
      delete demoState.artifacts[build.id]
    } else {
      kept.push(build)
    }
  }
  demoState.builds = kept
}

const ALL_ABILITIES: Array<TokenAbility> = [
  'read',
  'build',
  'release_operate',
  'release_manage',
  'manage',
]

export function grantableAbilities(role: UserRole): Array<TokenAbility> {
  if (role === 'owner' || role === 'admin') return ALL_ABILITIES
  if (role === 'developer')
    return ['read', 'build', 'release_operate', 'manage']
  return ['read']
}

export function checkAbilityEscalation(
  abilities: ReadonlyArray<TokenAbility> | undefined,
  allowed: ReadonlyArray<TokenAbility>,
): Response | null {
  const extra = abilities?.find((a) => !allowed.includes(a))
  return extra
    ? demoError(
        `Your role cannot give the '${extra}' ability, because it does not hold it`,
        'ability_escalation',
        403,
      )
    : null
}

export interface IssueDemoTokenInput {
  id: string
  name: string
  role: UserRole
  createdBy: string
  createdByEmail: string
  serviceAccount?: boolean
  issuedByEmail?: string
  expiresAt?: number | null
  abilities?: ReadonlyArray<TokenAbility>
  approvalAbilities?: ReadonlyArray<TokenAbility>
  projectIds?: ReadonlyArray<string>
}

export function issueDemoToken(input: IssueDemoTokenInput): ApiTokenSummary {
  const abilities = [
    ...new Set<TokenAbility>([
      'read',
      ...(input.abilities ?? ['read', 'build']),
    ]),
  ]
  const token: ApiTokenSummary = {
    id: input.id,
    name: input.name,
    prefix: `oore_${input.id.slice(-8)}`,
    role: input.role,
    created_by: input.createdBy,
    created_by_email: input.createdByEmail,
    created_at: ago(0),
    expires_at: input.expiresAt ?? null,
    last_used_at: null,
    is_expired: false,
    is_revoked: false,
    abilities,
    abilities_chosen: true,
    project_ids: [...(input.projectIds ?? [])],
  }
  if (input.serviceAccount !== undefined)
    token.service_account = input.serviceAccount
  if (input.issuedByEmail !== undefined)
    token.issued_by_email = input.issuedByEmail
  if (input.approvalAbilities !== undefined) {
    token.approval_abilities = input.approvalAbilities.filter((a) =>
      abilities.includes(a),
    )
  }
  demoState.apiTokens.unshift(token)
  return token
}
