import { HttpResponse, delay } from 'msw'
import * as z from 'zod'
import type {
  ApiTokenSummary,
  Build,
  IntegrationRepository,
  TokenAbility,
  UserRole,
} from '@oore/client/models'
import { requireDemoProjectPermission } from '../authorization'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { ago } from '../seed'
import { demoState } from '../state'

export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000)
}

export function demoDelay(ms: number): Promise<void> {
  return 'window' in globalThis ? delay(ms) : Promise.resolve()
}

export function demoError(error: string, code: string, status = 400): Response {
  return HttpResponse.json({ error, code }, { status })
}

export function demoNotFound(entity: string, code = 'not_found'): Response {
  return demoError(`${entity} not found`, code, 404)
}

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

export function pipelineProjectId(pipelineId: string): string | null {
  return (
    demoState.pipelines.find((pipeline) => pipeline.id === pipelineId)
      ?.project_id ?? null
  )
}

export function requireProjectRead(
  request: Request,
  projectId: string,
): Response | null {
  return getDemoProjectRole(getDemoPersonaFromRequest(request), projectId)
    ? null
    : demoNotFound('Project')
}

export function requirePipelinePermission(
  request: Request,
  pipelineId: string,
  permission: string,
): Response | null {
  const projectId = pipelineProjectId(pipelineId)
  if (!projectId) return demoNotFound('Pipeline')
  return requireDemoProjectPermission(request, projectId, permission)
}

export function findVisibleBuild(
  request: Request,
  buildId: string,
): Build | null {
  const build = demoState.builds.find((candidate) => candidate.id === buildId)
  if (!build) return null
  const persona = getDemoPersonaFromRequest(request)
  return getDemoProjectRole(persona, build.project_id) ? build : null
}

export function requireBuildPermission(
  request: Request,
  buildId: string,
  permission: string,
): { build: Build } | { denied: Response } {
  const build = demoState.builds.find((candidate) => candidate.id === buildId)
  if (!build) return { denied: demoNotFound('Build') }
  const denied = requireDemoProjectPermission(
    request,
    build.project_id,
    permission,
  )
  return denied ? { denied } : { build }
}

export function nextBuildNumber(projectId: string, floor = 0): number {
  return (
    Math.max(
      floor,
      ...demoState.builds
        .filter((candidate) => candidate.project_id === projectId)
        .map((candidate) => candidate.build_number),
    ) + 1
  )
}

export async function parseBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.output<Schema>> {
  return schema.parse(await request.json())
}

export function findRepository(
  repositoryId: string,
): IntegrationRepository | undefined {
  for (const repositories of Object.values(demoState.repositories)) {
    const repository = repositories?.find(({ id }) => id === repositoryId)
    if (repository) return repository
  }
  return undefined
}

export function deleteBuildsFor(predicate: (build: Build) => boolean): void {
  const buildIds = new Set<string>()
  const kept: Array<Build> = []
  for (const build of demoState.builds) {
    if (predicate(build)) buildIds.add(build.id)
    else kept.push(build)
  }
  demoState.builds = kept
  for (const buildId of buildIds) {
    delete demoState.buildEvents[buildId]
    delete demoState.buildLogs[buildId]
    delete demoState.artifacts[buildId]
  }
}

const ALL_ABILITIES: Array<TokenAbility> = [
  'read',
  'build',
  'release_operate',
  'release_manage',
  'manage',
]

/** What each role may give a token, as the daemon decides it. */
export function grantableAbilities(role: UserRole): Array<TokenAbility> {
  if (role === 'owner' || role === 'admin') return ALL_ABILITIES
  if (role === 'developer') {
    return ['read', 'build', 'release_operate', 'manage']
  }
  return ['read']
}

export function checkAbilityEscalation(
  abilities: ReadonlyArray<TokenAbility> | undefined,
  allowed: ReadonlyArray<TokenAbility>,
): Response | null {
  const extra = abilities?.find((ability) => !allowed.includes(ability))
  if (!extra) return null
  return demoError(
    `Your role cannot give the '${extra}' ability, because it does not hold it`,
    'ability_escalation',
    403,
  )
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
  if (input.serviceAccount !== undefined) {
    token.service_account = input.serviceAccount
  }
  if (input.issuedByEmail !== undefined) {
    token.issued_by_email = input.issuedByEmail
  }
  if (input.approvalAbilities !== undefined) {
    token.approval_abilities = input.approvalAbilities.filter((ability) =>
      abilities.includes(ability),
    )
  }
  demoState.apiTokens.unshift(token)
  return token
}
