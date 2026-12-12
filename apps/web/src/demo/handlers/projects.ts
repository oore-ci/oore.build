import { demoApi } from './api'
import * as z from 'zod'
import { ago } from '../seed'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import { requireDemoInstancePermission } from '../authorization'
import { demoRepositoryConfigFiles } from '../repository-config-files'
import { demoState, type DemoProject } from '../state'
import { demoAppStorePublishEnabled, demoPipelineIosSigning } from './pipelines'
import { demoPlayPublishEnabled } from './secrets'
import {
  deleteBuildsFor,
  demoDelay,
  demoError,
  demoNotFound,
  findRepository,
  instanceOnly,
  json,
  paginate,
  parseBody,
  projectOnly,
  projectRead,
  uid,
} from './helpers'
import { parseDemoJsonObject } from '../request'
import type {
  AddProjectMemberRequest,
  BuildPlatform,
  CreateProjectRequest,
  ProjectRole,
  UpdateProjectMemberRequest,
  User,
} from '@oore/client/models'

const projectRoleSchema = z.enum(['maintainer', 'developer', 'viewer'])
const projectMemberRequestSchema = z.toZod<AddProjectMemberRequest>()(
  z.object({ user_id: z.string(), role: projectRoleSchema }),
)
const projectRoleRequestSchema = z.toZod<UpdateProjectMemberRequest>()(
  z.object({ role: projectRoleSchema }),
)
const createProjectRequestSchema = z.toZod<CreateProjectRequest>()(
  z.object({
    name: z.string(),
    description: z.string().nullish(),
    repository_id: z.string().nullish(),
    local_repository_path: z.string().nullish(),
    default_branch: z.string().nullish(),
    auto_add_pipelines: z.boolean().nullish(),
  }),
)
const signingEnabledSchema = z.object({ enabled: z.boolean() })
const LIVE_STATES = new Set(['rolling', 'complete'])

function demoSetupProgress(projectId: string) {
  const pipeIds = demoState.pipelines
    .filter((p) => p.project_id === projectId)
    .map((p) => p.id)
  return {
    release_signing:
      demoState.signingIdentities.some((i) => i.project_id === projectId) ||
      pipeIds.some(
        (id) =>
          signingEnabledSchema.safeParse(demoState.androidSigning[id]?.release)
            .data?.enabled === true ||
          signingEnabledSchema.safeParse(demoPipelineIosSigning(id)).data
            ?.enabled === true,
      ),
    store_publishing: pipeIds.some(
      (id) => demoPlayPublishEnabled(id) || demoAppStorePublishEnabled(id),
    ),
    testers: false,
  }
}

function decorateProject<T extends DemoProject>(project: T, userId: string) {
  const platforms = new Set<BuildPlatform>()
  for (const p of demoState.pipelines) {
    if (p.project_id === project.id)
      p.execution_config.platforms.forEach((pl) => platforms.add(pl))
  }
  const lastBuild = demoState.builds
    .filter((b) => b.project_id === project.id)
    .reduce<number | undefined>(
      (max, b) => Math.max(max ?? 0, b.created_at),
      undefined,
    )
  const live = demoState.releases
    .filter(
      (r) =>
        r.project_id === project.id &&
        LIVE_STATES.has(r.state) &&
        r.version_name,
    )
    .sort((a, b) => b.updated_at - a.updated_at)[0]
  return {
    ...project,
    is_favorite: (demoState.favoriteProjects[userId] ?? []).includes(
      project.id,
    ),
    platforms: (['android', 'ios', 'macos'] as const).filter((pl) =>
      platforms.has(pl),
    ),
    last_build_at: lastBuild,
    live_version: live?.version_name ?? undefined,
  }
}

const projectMember = (
  project_id: string,
  user: User,
  role: ProjectRole,
  suffix: string | number = user.id,
  created_at = user.created_at,
  updated_at = user.updated_at,
) => ({
  id: `pm-demo-${project_id}-${suffix}`,
  project_id,
  user_id: user.id,
  role,
  user_email: user.email,
  user_role: user.role,
  user_display_name: user.display_name,
  user_avatar_url: user.avatar_url,
  created_at,
  updated_at,
})

function addProject(project: DemoProject, userId: string) {
  demoState.projects.unshift(project)
  demoState.projectRoles[project.id] = { [userId]: 'maintainer' }
  demoState.repositoryWorkflows[project.id] = []
  return json({ project }, 201)
}

export const projectHandlers = [
  demoApi.listProjects(async ({ request }) => {
    await demoDelay(150)
    const sp = new URL(request.url).searchParams
    const persona = getDemoPersonaFromRequest(request)
    let projects = demoState.projects.flatMap((p) => {
      const role = getDemoProjectRole(persona, p.id)
      return role
        ? [{ ...decorateProject(p, persona.userId), current_user_role: role }]
        : []
    })
    const integrationId = sp.get('integration_id')
    if (integrationId) {
      const repoIds = new Set(
        (demoState.repositories[integrationId] ?? []).map((r) => r.id),
      )
      projects = projects.filter(
        (p) => !!p.repository_id && repoIds.has(p.repository_id),
      )
    }
    const search = sp.get('search')?.trim().toLowerCase()
    if (search) {
      projects = projects.filter(
        (p) =>
          p.name.toLowerCase().includes(search) ||
          p.description?.toLowerCase().includes(search),
      )
    }
    const sort = sp.get('sort')
    const dir = sp.get('direction') === 'asc' ? 1 : -1
    projects.sort((l, r) => {
      if (sort === 'activity') {
        return (
          Number(r.is_favorite) - Number(l.is_favorite) ||
          (r.last_build_at ?? r.created_at) -
            (l.last_build_at ?? l.created_at) ||
          l.id.localeCompare(r.id)
        )
      }
      const cmp =
        sort === 'name'
          ? l.name.toLowerCase().localeCompare(r.name.toLowerCase())
          : (sort === 'updated_at' ? l.updated_at : l.created_at) -
            (sort === 'updated_at' ? r.updated_at : r.created_at)
      return (cmp || l.id.localeCompare(r.id)) * dir
    })
    const page = paginate(projects, sp)
    return json({ projects: page.items, total: page.total })
  }),

  demoApi.getProject(async ({ params, request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    const role = getDemoProjectRole(persona, String(params.project_id))
    const project = demoState.projects.find((p) => p.id === params.project_id)
    if (!project || !role) return demoNotFound('Project')
    return json({
      project: {
        ...decorateProject(project, persona.userId),
        current_user_role: role,
      },
      pipeline_count: demoState.pipelines.filter(
        (p) => p.project_id === project.id,
      ).length,
      build_count: demoState.builds.filter((b) => b.project_id === project.id)
        .length,
      current_user_role: role,
      setup: demoSetupProgress(project.id),
    })
  }),

  demoApi.detectProjectApp(async ({ params }) => {
    await demoDelay(400)
    const project = demoState.projects.find((p) => p.id === params.project_id)
    if (!project) return demoNotFound('Project')
    return json({
      reference: project.default_branch ?? 'main',
      flutter: true,
      app_name: project.name,
      platforms: ['android', 'ios'],
      config_files: demoRepositoryConfigFiles(project.id)
        .files.filter((f) => f.valid)
        .map((f) => f.path),
    })
  }),

  demoApi.createSampleProject(
    instanceOnly('projects:write', 1200, ({ request }) => {
      const persona = getDemoPersonaFromRequest(request)
      const now = ago(0)
      return addProject(
        {
          id: uid('proj-demo-sample'),
          name: 'Sample app',
          description: 'A new Flutter app Oore created to show a first build.',
          repository_id: 'local:oore-sample',
          repository_full_name: 'oore_sample_3f9c2a1e',
          repository_provider: 'local_git',
          default_branch: 'main',
          settings: {},
          auto_add_pipelines: true,
          created_by: persona.userId,
          created_at: now,
          updated_at: now,
        },
        persona.userId,
      )
    }),
  ),

  demoApi.listProjectMembers(
    projectRead(120, (_, projectId) =>
      json({
        members: Object.entries(demoState.projectRoles[projectId] ?? {}).map(
          ([userId, role], idx) =>
            projectMember(
              projectId,
              demoState.users.find((c) => c.id === userId)!,
              role,
              idx,
            ),
        ),
      }),
    ),
  ),

  demoApi.listProjectMemberCandidates(
    projectOnly('members:write', 120, (_, projectId) =>
      json({
        candidates: demoState.users.flatMap((u) =>
          (u.role === 'developer' || u.role === 'qa_viewer') &&
          (u.status === 'active' || u.status === 'invited') &&
          !demoState.projectRoles[projectId]?.[u.id]
            ? [
                {
                  id: u.id,
                  email: u.email,
                  display_name: u.display_name,
                  role: u.role,
                  status: u.status,
                },
              ]
            : [],
        ),
      }),
    ),
  ),

  demoApi.addProjectMember(
    projectOnly('members:write', 200, async ({ request }, projectId) => {
      const body = await parseBody(request, projectMemberRequestSchema)
      const user = demoState.users.find((c) => c.id === body.user_id)
      if (!user) return demoNotFound('User')
      if (user.role === 'qa_viewer' && body.role !== 'viewer') {
        return demoError(
          'QA users can only be project viewers.',
          'invalid_input',
        )
      }
      if (user.role === 'owner' || user.role === 'admin') {
        return demoError(
          'Owner and admin users already have full access to all projects',
          'invalid_user',
        )
      }
      if (demoState.projectRoles[projectId]?.[user.id]) {
        return demoError(
          'User is already a member of this project',
          'already_member',
          409,
        )
      }
      ;(demoState.projectRoles[projectId] ??= {})[user.id] = body.role
      const now = ago(0)
      return json(
        {
          member: projectMember(projectId, user, body.role, user.id, now, now),
        },
        201,
      )
    }),
  ),

  demoApi.updateProjectMember(
    projectOnly(
      'members:write',
      180,
      async ({ params, request }, projectId) => {
        const userId = String(params.user_id)
        const body = await parseBody(request, projectRoleRequestSchema)
        const user = demoState.users.find((c) => c.id === userId)
        if (!user) return demoNotFound('User')
        if (user.role === 'qa_viewer' && body.role !== 'viewer') {
          return demoError(
            'QA users can only be project viewers.',
            'invalid_input',
          )
        }
        ;(demoState.projectRoles[projectId] ??= {})[userId] = body.role
        return json({
          member: projectMember(
            projectId,
            user,
            body.role,
            user.id,
            user.created_at,
            ago(0),
          ),
        })
      },
    ),
  ),

  demoApi.removeProjectMember(
    projectOnly('members:write', 180, ({ params }, projectId) => {
      delete demoState.projectRoles[projectId]?.[String(params.user_id)]
      return json({ ok: true })
    }),
  ),

  demoApi.createProject(
    instanceOnly('projects:write', 300, async ({ request }) => {
      const persona = getDemoPersonaFromRequest(request)
      const body = await parseBody(request, createProjectRequestSchema)
      const repo = body.repository_id
        ? findRepository(body.repository_id)
        : undefined
      if (body.repository_id && !repo) return demoNotFound('Repository')
      const path = body.local_repository_path?.trim()
      if (path !== undefined) {
        if (demoState.setupStatus.runtime_mode !== 'local') {
          return demoError(
            'Local repositories are only available in local mode',
            'mode_restricted',
            403,
          )
        }
        if (!path.startsWith('/')) {
          return demoError(
            'local_repository_path must be an absolute path',
            'invalid_input',
          )
        }
      }
      const folder = path?.split('/').filter(Boolean).at(-1)
      const now = ago(0)
      return addProject(
        {
          id: uid('proj-demo-new'),
          name: body.name,
          description: body.description,
          repository_id:
            body.repository_id ?? (folder ? `local:${folder}` : undefined),
          repository_full_name: repo?.full_name ?? folder,
          repository_provider: folder ? 'local_git' : undefined,
          repository_avatar_url: repo?.avatar_url,
          default_branch: body.default_branch ?? repo?.default_branch ?? 'main',
          settings: {},
          auto_add_pipelines: body.auto_add_pipelines ?? true,
          created_by: persona.userId,
          created_at: now,
          updated_at: now,
        },
        persona.userId,
      )
    }),
  ),

  demoApi.updateProject(
    projectOnly('projects:write', 200, async ({ request }, projectId) => {
      const body = await parseDemoJsonObject(request)
      if ('repository_id' in body) {
        const denied = requireDemoInstancePermission(request, 'projects:write')
        if (denied) return denied
      }
      const project = demoState.projects.find((p) => p.id === projectId)
      if (!project) return demoNotFound('Project')
      const repoId = z.string().safeParse(body.repository_id)
      const repo = repoId.success ? findRepository(repoId.data) : undefined
      if (repoId.success && !repo) return demoNotFound('Repository')
      Object.assign(project, body, { updated_at: ago(0) })
      if (repo) {
        project.repository_full_name = repo.full_name
        project.repository_avatar_url = repo.avatar_url
      }
      return json({ project })
    }),
  ),

  demoApi.deleteProject(
    projectOnly('projects:delete', 200, (_, projectId) => {
      demoState.projects = demoState.projects.filter((p) => p.id !== projectId)
      demoState.pipelines = demoState.pipelines.filter(
        (p) => p.project_id !== projectId,
      )
      deleteBuildsFor((b) => b.project_id === projectId)
      delete demoState.projectRoles[projectId]
      delete demoState.repositoryWorkflows[projectId]
      delete demoState.repositoryWorkflowBranches[projectId]
      return json({ ok: true })
    }),
  ),
]
