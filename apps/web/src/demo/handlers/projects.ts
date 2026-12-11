import { demoApi } from './api'
import { HttpResponse } from 'msw'
import * as z from 'zod'
import { ago } from '../seed'
import { getDemoPersonaFromRequest, getDemoProjectRole } from '../personas'
import {
  requireDemoInstancePermission,
  requireDemoProjectPermission,
} from '../authorization'
import { demoRepositoryConfigFiles } from '../repository-config-files'
import { demoState } from '../state'
import { demoAppStorePublishEnabled, demoPipelineIosSigning } from './pipelines'
import { demoPlayPublishEnabled } from './secrets'
import {
  deleteBuildsFor,
  demoDelay,
  demoError,
  demoNotFound,
  findRepository,
  paginate,
  parseBody,
  requireProjectRead,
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
import type { DemoProject } from '../state'

const projectRoleSchema = z.enum(['maintainer', 'developer', 'viewer'])
const projectMemberRequestSchema = z.toZod<AddProjectMemberRequest>()(
  z.object({
    user_id: z.string(),
    role: projectRoleSchema,
  }),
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

/** What the project has set up after its first install. */
function demoSetupProgress(projectId: string) {
  const pipelineIds = demoState.pipelines
    .filter((pipeline) => pipeline.project_id === projectId)
    .map((pipeline) => pipeline.id)
  return {
    // As on the daemon: a pipeline signs, or the signing library holds an
    // identity.
    release_signing:
      demoState.signingIdentities.some(
        (identity) => identity.project_id === projectId,
      ) ||
      pipelineIds.some(
        (id) =>
          signingEnabledSchema.safeParse(demoState.androidSigning[id]?.release)
            .data?.enabled === true ||
          signingEnabledSchema.safeParse(demoPipelineIosSigning(id)).data
            ?.enabled === true,
      ),
    store_publishing: pipelineIds.some(
      (id) => demoPlayPublishEnabled(id) || demoAppStorePublishEnabled(id),
    ),
    testers: false,
  }
}

const LIVE_STATES = new Set(['rolling', 'complete'])

/** Adds the per-person and derived fields the backend computes. */
function decorateProject<T extends DemoProject>(project: T, userId: string) {
  const platforms = new Set<BuildPlatform>()
  for (const pipeline of demoState.pipelines) {
    if (pipeline.project_id !== project.id) continue
    for (const platform of pipeline.execution_config.platforms) {
      platforms.add(platform)
    }
  }
  const lastBuild = demoState.builds
    .filter((build) => build.project_id === project.id)
    .reduce<number | undefined>(
      (latest, build) => Math.max(latest ?? 0, build.created_at),
      undefined,
    )
  const live = demoState.releases
    .filter(
      (release) =>
        release.project_id === project.id &&
        LIVE_STATES.has(release.state) &&
        release.version_name,
    )
    .sort((left, right) => right.updated_at - left.updated_at)[0]
  return {
    ...project,
    is_favorite: (demoState.favoriteProjects[userId] ?? []).includes(
      project.id,
    ),
    platforms: (['android', 'ios', 'macos'] as const).filter((platform) =>
      platforms.has(platform),
    ),
    last_build_at: lastBuild,
    live_version: live?.version_name ?? undefined,
  }
}

function projectMember(
  projectId: string,
  user: User,
  role: ProjectRole,
  suffix: string | number = user.id,
  createdAt = user.created_at,
  updatedAt = user.updated_at,
) {
  return {
    id: `pm-demo-${projectId}-${suffix}`,
    project_id: projectId,
    user_id: user.id,
    role,
    user_email: user.email,
    user_role: user.role,
    user_display_name: user.display_name,
    user_avatar_url: user.avatar_url,
    created_at: createdAt,
    updated_at: updatedAt,
  }
}

export const projectHandlers = [
  demoApi.listProjects(async ({ request }) => {
    await demoDelay(150)
    const url = new URL(request.url)
    const persona = getDemoPersonaFromRequest(request)
    let projects = demoState.projects.flatMap((project) => {
      const role = getDemoProjectRole(persona, project.id)
      return role
        ? [
            {
              ...decorateProject(project, persona.userId),
              current_user_role: role,
            },
          ]
        : []
    })
    const integrationId = url.searchParams.get('integration_id')
    if (integrationId) {
      const repositoryIds = new Set(
        (demoState.repositories[integrationId] ?? []).map(
          (repository) => repository.id,
        ),
      )
      projects = projects.filter(
        (project) =>
          !!project.repository_id && repositoryIds.has(project.repository_id),
      )
    }
    const search = url.searchParams.get('search')?.trim().toLowerCase()
    if (search) {
      projects = projects.filter(
        (project) =>
          project.name.toLowerCase().includes(search) ||
          project.description?.toLowerCase().includes(search),
      )
    }

    const sort = url.searchParams.get('sort')
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1
    projects.sort((left, right) => {
      if (sort === 'activity') {
        return (
          Number(right.is_favorite) - Number(left.is_favorite) ||
          (right.last_build_at ?? right.created_at) -
            (left.last_build_at ?? left.created_at) ||
          left.id.localeCompare(right.id)
        )
      }
      const compared =
        sort === 'name'
          ? left.name.toLowerCase().localeCompare(right.name.toLowerCase())
          : (sort === 'updated_at' ? left.updated_at : left.created_at) -
            (sort === 'updated_at' ? right.updated_at : right.created_at)
      return (compared || left.id.localeCompare(right.id)) * direction
    })

    const page = paginate(projects, url.searchParams)
    return HttpResponse.json({ projects: page.items, total: page.total })
  }),

  demoApi.getProject(async ({ params, request }) => {
    await demoDelay(150)
    const persona = getDemoPersonaFromRequest(request)
    const role = getDemoProjectRole(persona, String(params.project_id))
    const project = demoState.projects.find((p) => p.id === params.project_id)
    if (!project || !role) return demoNotFound('Project')
    return HttpResponse.json({
      project: {
        ...decorateProject(project, persona.userId),
        current_user_role: role,
      },
      pipeline_count: demoState.pipelines.filter(
        (pipeline) => pipeline.project_id === project.id,
      ).length,
      build_count: demoState.builds.filter(
        (build) => build.project_id === project.id,
      ).length,
      current_user_role: role,
      setup: demoSetupProgress(project.id),
    })
  }),

  demoApi.detectProjectApp(async ({ params }) => {
    await demoDelay(400)
    const project = demoState.projects.find((p) => p.id === params.project_id)
    if (!project) return demoNotFound('Project')
    return HttpResponse.json({
      reference: project.default_branch ?? 'main',
      flutter: true,
      app_name: project.name,
      platforms: ['android', 'ios'],
      config_files: demoRepositoryConfigFiles(project.id)
        .files.filter((file) => file.valid)
        .map((file) => file.path),
    })
  }),

  demoApi.createSampleProject(async ({ request }) => {
    await demoDelay(1200)
    const forbidden = requireDemoInstancePermission(request, 'projects:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const project = {
      id: `proj-demo-sample-${crypto.randomUUID().slice(0, 8)}`,
      name: 'Sample app',
      description: 'A new Flutter app Oore created to show a first build.',
      repository_id: 'local:oore-sample',
      repository_full_name: 'oore_sample_3f9c2a1e',
      repository_provider: 'local_git' as const,
      default_branch: 'main',
      settings: {},
      auto_add_pipelines: true,
      created_by: persona.userId,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.projects.unshift(project)
    demoState.projectRoles[project.id] = { [persona.userId]: 'maintainer' }
    demoState.repositoryWorkflows[project.id] = []
    return HttpResponse.json({ project }, { status: 201 })
  }),

  demoApi.listProjectMembers(async ({ params, request }) => {
    await demoDelay(120)
    const projectId = String(params.project_id)
    const denied = requireProjectRead(request, projectId)
    if (denied) return denied
    const memberRoles = Object.entries(demoState.projectRoles[projectId] ?? {})
    return HttpResponse.json({
      members: memberRoles.map(([userId, role], index) => {
        const user = demoState.users.find(
          (candidate) => candidate.id === userId,
        )!
        return projectMember(projectId, user, role, index)
      }),
    })
  }),

  demoApi.listProjectMemberCandidates(async ({ params, request }) => {
    await demoDelay(120)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'members:write',
    )
    if (forbidden) return forbidden
    return HttpResponse.json({
      candidates: demoState.users.flatMap((user) =>
        (user.role === 'developer' || user.role === 'qa_viewer') &&
        (user.status === 'active' || user.status === 'invited') &&
        !demoState.projectRoles[projectId]?.[user.id]
          ? [
              {
                id: user.id,
                email: user.email,
                display_name: user.display_name,
                role: user.role,
                status: user.status,
              },
            ]
          : [],
      ),
    })
  }),

  demoApi.addProjectMember(async ({ params, request }) => {
    await demoDelay(200)
    const projectId = String(params.project_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'members:write',
    )
    if (forbidden) return forbidden
    const body = await parseBody(request, projectMemberRequestSchema)
    const user = demoState.users.find(
      (candidate) => candidate.id === body.user_id,
    )
    if (!user) return demoNotFound('User')
    if (user.role === 'qa_viewer' && body.role !== 'viewer') {
      return demoError('QA users can only be project viewers.', 'invalid_input')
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
    demoState.projectRoles[projectId] ??= {}
    demoState.projectRoles[projectId][user.id] = body.role
    return HttpResponse.json(
      {
        member: projectMember(
          projectId,
          user,
          body.role,
          user.id,
          ago(0),
          ago(0),
        ),
      },
      { status: 201 },
    )
  }),

  demoApi.updateProjectMember(async ({ params, request }) => {
    await demoDelay(180)
    const projectId = String(params.project_id)
    const userId = String(params.user_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'members:write',
    )
    if (forbidden) return forbidden
    const body = await parseBody(request, projectRoleRequestSchema)
    const user = demoState.users.find((candidate) => candidate.id === userId)
    if (!user) return demoNotFound('User')
    if (user.role === 'qa_viewer' && body.role !== 'viewer') {
      return demoError('QA users can only be project viewers.', 'invalid_input')
    }
    demoState.projectRoles[projectId] ??= {}
    demoState.projectRoles[projectId][userId] = body.role
    return HttpResponse.json({
      member: projectMember(
        projectId,
        user,
        body.role,
        user.id,
        user.created_at,
        ago(0),
      ),
    })
  }),

  demoApi.removeProjectMember(async ({ params, request }) => {
    await demoDelay(180)
    const projectId = String(params.project_id)
    const userId = String(params.user_id)
    const forbidden = requireDemoProjectPermission(
      request,
      projectId,
      'members:write',
    )
    if (forbidden) return forbidden
    delete demoState.projectRoles[projectId]?.[userId]
    return HttpResponse.json({ ok: true })
  }),

  demoApi.createProject(async ({ request }) => {
    await demoDelay(300)
    const forbidden = requireDemoInstancePermission(request, 'projects:write')
    if (forbidden) return forbidden
    const persona = getDemoPersonaFromRequest(request)
    const body = await parseBody(request, createProjectRequestSchema)
    const repository = body.repository_id
      ? findRepository(body.repository_id)
      : undefined
    if (body.repository_id && !repository) return demoNotFound('Repository')
    // A folder on the Mac, as a Local Only Oore adds an app.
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
    const project = {
      id: `proj-demo-new-${crypto.randomUUID().slice(0, 8)}`,
      name: body.name,
      description: body.description,
      repository_id:
        body.repository_id ?? (folder ? `local:${folder}` : undefined),
      // The daemon joins these from the repository row.
      repository_full_name: repository?.full_name ?? folder,
      repository_provider: folder ? ('local_git' as const) : undefined,
      repository_avatar_url: repository?.avatar_url,
      default_branch:
        body.default_branch ?? repository?.default_branch ?? 'main',
      settings: {},
      auto_add_pipelines: body.auto_add_pipelines ?? true,
      created_by: persona.userId,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.projects.unshift(project)
    demoState.projectRoles[project.id] = { [persona.userId]: 'maintainer' }
    demoState.repositoryWorkflows[project.id] = []
    return HttpResponse.json({ project }, { status: 201 })
  }),

  demoApi.updateProject(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoProjectPermission(
      request,
      String(params.project_id),
      'projects:write',
    )
    if (forbidden) return forbidden
    const body = await parseDemoJsonObject(request)
    if ('repository_id' in body) {
      const sourceForbidden = requireDemoInstancePermission(
        request,
        'projects:write',
      )
      if (sourceForbidden) return sourceForbidden
    }
    const project = demoState.projects.find((p) => p.id === params.project_id)
    if (!project) return demoNotFound('Project')
    const repositoryId = z.string().safeParse(body.repository_id)
    const repository = repositoryId.success
      ? findRepository(repositoryId.data)
      : undefined
    if (repositoryId.success && !repository) return demoNotFound('Repository')
    Object.assign(project, body, { updated_at: ago(0) })
    if (repository) {
      project.repository_full_name = repository.full_name
      project.repository_avatar_url = repository.avatar_url
    }
    return HttpResponse.json({ project })
  }),

  demoApi.deleteProject(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoProjectPermission(
      request,
      String(params.project_id),
      'projects:delete',
    )
    if (forbidden) return forbidden
    const projectId = String(params.project_id)
    demoState.projects = demoState.projects.filter(
      (project) => project.id !== projectId,
    )
    demoState.pipelines = demoState.pipelines.filter(
      (pipeline) => pipeline.project_id !== projectId,
    )
    deleteBuildsFor((build) => build.project_id === projectId)
    delete demoState.projectRoles[projectId]
    delete demoState.repositoryWorkflows[projectId]
    delete demoState.repositoryWorkflowBranches[projectId]
    return HttpResponse.json({ ok: true })
  }),
]
