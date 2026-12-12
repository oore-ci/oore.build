import { demoApi } from './api'
import * as z from 'zod'
import { ago } from '../seed'
import type { Integration } from '@oore/client/models'
import { demoState } from '../state'
import {
  demoDelay,
  demoError,
  demoNotFound,
  instanceOnly,
  json,
  matchesQuery,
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
      (i) =>
        i.provider === 'gitlab' &&
        i.status === 'error' &&
        (!resourceId || i.id === resourceId),
    )
    if (!source) return json({ incidents: [] })
    return json({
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
    const sp = new URL(request.url).searchParams
    const provider = sp.get('provider')
    const query = sp.get('q')
    const sort = sp.get('sort') ?? 'updated_at'
    const dir = sp.get('direction') === 'asc' ? 1 : -1
    const list = demoState.integrations
      .filter(
        (i) =>
          (!provider || i.provider === provider) &&
          matchesQuery(query, [
            i.display_name,
            i.provider,
            i.host_url,
            i.auth_mode,
            i.status,
          ]),
      )
      .sort((l, r) => {
        const cmp =
          sort === 'name'
            ? (l.display_name ?? l.provider).localeCompare(
                r.display_name ?? r.provider,
              )
            : sort === 'provider'
              ? l.provider.localeCompare(r.provider)
              : sort === 'status'
                ? l.status.localeCompare(r.status)
                : l.updated_at - r.updated_at
        return dir * cmp
      })
    const page = paginate(list, sp, 20, 200)
    return json({
      integrations: page.items,
      total: page.total,
      active_total: demoState.integrations.filter((i) => i.status === 'active')
        .length,
    })
  }),

  demoApi.getIntegration(async ({ params }) => {
    await demoDelay(150)
    const integration = demoState.integrations.find((i) => i.id === params.id)
    if (!integration) return demoNotFound('Integration')
    return json({
      integration,
      installation_count: (demoState.installations[integration.id] ?? [])
        .length,
      repository_count: (demoState.repositories[integration.id] ?? []).length,
      last_webhook_at: ago(3600),
    })
  }),

  demoApi.deleteIntegration(
    instanceOnly('integrations:delete', 200, ({ params }) => {
      const id = String(params.id)
      const repoIds = new Set(
        (demoState.repositories[id] ?? []).map((r) => r.id),
      )
      demoState.integrations = demoState.integrations.filter((i) => i.id !== id)
      delete demoState.installations[id]
      delete demoState.repositories[id]
      for (const p of demoState.projects) {
        if (p.repository_id && repoIds.has(p.repository_id)) {
          p.repository_id = undefined
          p.repository_full_name = undefined
          p.repository_avatar_url = undefined
        }
      }
      return json({ ok: true })
    }),
  ),

  demoApi.listRepositories(async ({ params, request }) => {
    await demoDelay(150)
    const integration = demoState.integrations.find((c) => c.id === params.id)
    if (demoState.scenario === 'degraded' && integration?.status === 'error') {
      return demoError(
        'Source synchronization is unavailable.',
        'source_error',
        503,
      )
    }
    const sp = new URL(request.url).searchParams
    const query = sp.get('q')
    const filtered = (demoState.repositories[String(params.id)] ?? []).filter(
      (r) =>
        matchesQuery(query, [
          r.full_name,
          r.default_branch,
          r.is_private ? 'private' : 'public',
        ]),
    )
    const page = paginate(filtered, sp, 500, 500)
    return json({ repositories: page.items, total: page.total })
  }),

  demoApi.listSourceRepositories(async ({ request }) => {
    await demoDelay(150)
    const sp = new URL(request.url).searchParams
    const query = sp.get('q')
    const repos = Object.entries(demoState.repositories)
      .flatMap(([integrationId, list]) => {
        const i = demoState.integrations.find((c) => c.id === integrationId)
        return i
          ? (list ?? []).map((r) => ({
              ...r,
              integration_id: i.id,
              provider: i.provider,
              host_url: i.host_url,
            }))
          : []
      })
      .filter((r) =>
        matchesQuery(query, [
          r.full_name,
          r.default_branch,
          r.provider,
          r.host_url,
        ]),
      )
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
    const page = paginate(repos, sp, 100, 100)
    return json({ repositories: page.items, total: page.total })
  }),

  demoApi.syncInstallations(
    instanceOnly('integrations:write', 300, ({ params }) =>
      json({ installations: demoState.installations[String(params.id)] ?? [] }),
    ),
  ),
  demoApi.githubStart(
    instanceOnly('integrations:write', 200, () =>
      json({ create_url: '#demo-github-app' }),
    ),
  ),
  demoApi.gitlabStart(
    instanceOnly('integrations:write', 300, () =>
      json({ integration: demoState.integrations[1] }),
    ),
  ),
  demoApi.gitlabAuthorize(
    instanceOnly('integrations:write', 200, () =>
      json({ authorize_url: '#demo-gitlab-auth' }),
    ),
  ),

  demoApi.checkGitlabPersonalToken(async ({ params }) => {
    await demoDelay(200)
    const integration = demoState.integrations.find((c) => c.id === params.id)
    return json({
      status: integration?.status === 'error' ? 'rejected' : 'valid',
      checked_at: ago(0),
      expires_at: ago(-60 * 86_400),
    })
  }),

  demoApi.replaceGitlabPersonalToken(
    instanceOnly('integrations:write', 300, ({ params }) => {
      const integration = demoState.integrations.find((c) => c.id === params.id)
      if (integration) {
        integration.status = 'active'
        integration.status_reason = undefined
      }
      return json({
        status: 'valid',
        checked_at: ago(0),
        expires_at: ago(-365 * 86_400),
      })
    }),
  ),

  demoApi.rotateGitlabRepositoryWebhookSecret(
    instanceOnly('integrations:write', 200, ({ params }) =>
      json({
        repository_id: String(params.id),
        rotated_at: ago(0),
        webhook_secret: `glwh_demo_${crypto.randomUUID().replaceAll('-', '')}`,
      }),
    ),
  ),

  demoApi.createLocalGitIntegration(
    instanceOnly('integrations:write', 200, async ({ request }) => {
      const payload = await parseBody(request, createLocalGitSchema)
      const now = nowEpoch()
      const idx =
        demoState.integrations.filter((c) => c.provider === 'local_git')
          .length + 1
      const pad = idx.toString().padStart(3, '0')
      const integration: Integration = {
        id: `integ-demo-local-${pad}`,
        provider: 'local_git',
        host_url: 'local://filesystem',
        auth_mode: 'local_path',
        status: 'active',
        display_name: payload.display_name || `local-repo-${idx}`,
        created_by: 'usr-demo-owner-001',
        created_at: now,
        updated_at: now,
      }
      const repository = {
        id: `repo-demo-local-${pad}`,
        installation_id: '',
        external_id: payload.repository_path ?? '/tmp/demo-repo',
        full_name: (payload.repository_path ?? 'demo-repo').split('/').pop()!,
        is_private: true,
        created_at: now,
        updated_at: now,
      }
      demoState.integrations.unshift(integration)
      demoState.repositories[integration.id] = [repository]
      demoState.installations[integration.id] = []
      return json({ integration, repository })
    }),
  ),
]
