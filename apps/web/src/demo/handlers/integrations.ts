import { demoApi } from './api'
import { HttpResponse } from 'msw'
import * as z from 'zod'
import { ago } from '../seed'
import type { Integration } from '@oore/client/models'
import { requireDemoInstancePermission } from '../authorization'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  demoNotFound,
  nowEpoch,
  paginate,
  parseBody,
} from './helpers'

const createLocalGitSchema = z.object({
  repository_path: z.string().optional(),
  display_name: z.string().optional(),
})

export const integrationHandlers = [
  demoApi.listOperatorIncidents(async ({ request }) => {
    await demoDelay(80)
    const resourceId = new URL(request.url).searchParams.get('resource_id')
    const source = demoState.integrations.find(
      (integration) =>
        integration.provider === 'gitlab' &&
        integration.status === 'error' &&
        (!resourceId || integration.id === resourceId),
    )
    if (!source) return HttpResponse.json({ incidents: [] })
    return HttpResponse.json({
      incidents: [
        {
          id: `incident-${source.id}`,
          status: 'open',
          severity: 'critical',
          reason: 'rejected',
          first_occurrence_at: ago(7200),
          latest_occurrence_at: ago(600),
          occurrence_count: 3,
          resource_kind: 'source',
          resource_id: source.id,
          resource_name: source.display_name ?? 'GitLab source',
          repair_action: 'Reconnect GitLab',
          repair_url: `/settings/sources/${source.id}?tab=connection`,
        },
      ],
    })
  }),

  demoApi.listIntegrations(async ({ request }) => {
    await demoDelay(150)
    const url = new URL(request.url)
    const provider = url.searchParams.get('provider')
    const query = url.searchParams.get('q')?.toLowerCase()
    const sort = url.searchParams.get('sort') ?? 'updated_at'
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1
    const integrations = (
      provider
        ? demoState.integrations.filter((item) => item.provider === provider)
        : demoState.integrations
    )
      .filter((integration) =>
        query
          ? [
              integration.display_name,
              integration.provider,
              integration.host_url,
              integration.auth_mode,
              integration.status,
            ]
              .filter(Boolean)
              .some((value) => value?.toLowerCase().includes(query))
          : true,
      )
      .slice()
      .sort((left, right) => {
        const result =
          sort === 'name'
            ? (left.display_name ?? left.provider).localeCompare(
                right.display_name ?? right.provider,
              )
            : sort === 'provider'
              ? left.provider.localeCompare(right.provider)
              : sort === 'status'
                ? left.status.localeCompare(right.status)
                : left.updated_at - right.updated_at
        return direction * result
      })
    const page = paginate(integrations, url.searchParams, 20, 200)
    return HttpResponse.json({
      integrations: page.items,
      total: page.total,
      active_total: demoState.integrations.filter(
        (integration) => integration.status === 'active',
      ).length,
    })
  }),

  demoApi.getIntegration(async ({ params }) => {
    await demoDelay(150)
    const integration = demoState.integrations.find((i) => i.id === params.id)
    if (!integration) return demoNotFound('Integration')
    const installations = demoState.installations[integration.id] ?? []
    const repos = demoState.repositories[integration.id] ?? []
    return HttpResponse.json({
      integration,
      installation_count: installations.length,
      repository_count: repos.length,
      last_webhook_at: ago(3600),
    })
  }),

  demoApi.deleteIntegration(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:delete',
    )
    if (forbidden) return forbidden
    const id = String(params.id)
    const repositoryIds = new Set(
      (demoState.repositories[id] ?? []).map((repository) => repository.id),
    )
    demoState.integrations = demoState.integrations.filter(
      (integration) => integration.id !== id,
    )
    delete demoState.installations[id]
    delete demoState.repositories[id]
    for (const project of demoState.projects) {
      if (project.repository_id && repositoryIds.has(project.repository_id)) {
        project.repository_id = undefined
        project.repository_full_name = undefined
        project.repository_avatar_url = undefined
      }
    }
    return HttpResponse.json({ ok: true })
  }),

  demoApi.listRepositories(async ({ params, request }) => {
    await demoDelay(150)
    const integration = demoState.integrations.find(
      (candidate) => candidate.id === params.id,
    )
    if (demoState.scenario === 'degraded' && integration?.status === 'error') {
      return demoError(
        'Source synchronization is unavailable.',
        'source_error',
        503,
      )
    }
    const url = new URL(request.url)
    const repositories = demoState.repositories[String(params.id)] ?? []
    const query = url.searchParams.get('q')?.toLowerCase()
    const filtered = repositories.filter((repository) =>
      query
        ? [
            repository.full_name,
            repository.default_branch,
            repository.is_private ? 'private' : 'public',
          ]
            .filter(Boolean)
            .some((value) => value?.toLowerCase().includes(query))
        : true,
    )
    const page = paginate(filtered, url.searchParams, 500, 500)
    return HttpResponse.json({
      repositories: page.items,
      total: page.total,
    })
  }),

  demoApi.listSourceRepositories(async ({ request }) => {
    await demoDelay(150)
    const url = new URL(request.url)
    const query = url.searchParams.get('q')?.toLowerCase()
    const repositories = Object.entries(demoState.repositories)
      .flatMap(([integrationId, repositories]) => {
        const integration = demoState.integrations.find(
          (candidate) => candidate.id === integrationId,
        )
        if (!integration) return []
        return (repositories ?? []).map((repository) => ({
          ...repository,
          integration_id: integration.id,
          provider: integration.provider,
          host_url: integration.host_url,
        }))
      })
      .filter((repository) =>
        query
          ? [
              repository.full_name,
              repository.default_branch,
              repository.provider,
              repository.host_url,
            ]
              .filter(Boolean)
              .some((value) => value?.toLowerCase().includes(query))
          : true,
      )
      .slice()
      .sort((left, right) => left.full_name.localeCompare(right.full_name))
    const page = paginate(repositories, url.searchParams, 100, 100)
    return HttpResponse.json({
      repositories: page.items,
      total: page.total,
    })
  }),

  demoApi.syncInstallations(async ({ params, request }) => {
    await demoDelay(300)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    return HttpResponse.json({
      installations: demoState.installations[String(params.id)] ?? [],
    })
  }),

  // GitHub App creation — return a no-op URL
  demoApi.githubStart(async ({ request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    return HttpResponse.json({ create_url: '#demo-github-app' })
  }),

  // GitLab integration
  demoApi.gitlabStart(async ({ request }) => {
    await demoDelay(300)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    return HttpResponse.json({ integration: demoState.integrations[1] })
  }),

  demoApi.gitlabAuthorize(async ({ request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    return HttpResponse.json({ authorize_url: '#demo-gitlab-auth' })
  }),

  // GitLab access tokens: checking one, replacing one, and the webhook
  // secret a repository needs when Oore signs in with a token.
  demoApi.checkGitlabPersonalToken(async ({ params }) => {
    await demoDelay(200)
    const integration = demoState.integrations.find(
      (candidate) => candidate.id === params.id,
    )
    return HttpResponse.json({
      status: integration?.status === 'error' ? 'rejected' : 'valid',
      checked_at: ago(0),
      expires_at: ago(-60 * 86_400),
    })
  }),

  demoApi.replaceGitlabPersonalToken(async ({ params, request }) => {
    await demoDelay(300)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    const integration = demoState.integrations.find(
      (candidate) => candidate.id === params.id,
    )
    if (integration) {
      integration.status = 'active'
      integration.status_reason = undefined
    }
    return HttpResponse.json({
      status: 'valid',
      checked_at: ago(0),
      expires_at: ago(-365 * 86_400),
    })
  }),

  demoApi.rotateGitlabRepositoryWebhookSecret(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    return HttpResponse.json({
      repository_id: String(params.id),
      rotated_at: ago(0),
      webhook_secret: `glwh_demo_${crypto.randomUUID().replaceAll('-', '')}`,
    })
  }),

  demoApi.createLocalGitIntegration(async ({ request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(
      request,
      'integrations:write',
    )
    if (forbidden) return forbidden
    const payload = await parseBody(request, createLocalGitSchema)
    const now = nowEpoch()
    const index =
      demoState.integrations.filter(
        (candidate) => candidate.provider === 'local_git',
      ).length + 1
    const integration: Integration = {
      id: `integ-demo-local-${index.toString().padStart(3, '0')}`,
      provider: 'local_git',
      host_url: 'local://filesystem',
      auth_mode: 'local_path',
      status: 'active',
      display_name: payload.display_name || `local-repo-${index}`,
      created_by: 'usr-demo-owner-001',
      created_at: now,
      updated_at: now,
    }
    demoState.integrations.unshift(integration)
    const repository = {
      id: `repo-demo-local-${index.toString().padStart(3, '0')}`,
      installation_id: '',
      external_id: payload.repository_path ?? '/tmp/demo-repo',
      full_name: (payload.repository_path ?? 'demo-repo').split('/').pop()!,
      is_private: true,
      created_at: now,
      updated_at: now,
    }
    demoState.repositories[integration.id] = [repository]
    demoState.installations[integration.id] = []

    return HttpResponse.json({
      integration,
      repository,
    })
  }),
]
