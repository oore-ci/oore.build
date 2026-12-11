import { demoApi } from './api'
import { HttpResponse, http } from 'msw'
import * as z from 'zod'
import { ago } from '../seed'
import { requireDemoInstancePermission } from '../authorization'
import { demoState } from '../state'
import { demoDelay, demoNotFound, paginate, parseBody } from './helpers'

const updateRunnerSchema = z.object({
  name: z.string().optional(),
  custom_labels: z.array(z.string()).optional(),
  max_concurrent_builds: z.number().int().min(1).max(8).optional(),
})

export const runnerHandlers = [
  demoApi.listRunners(async ({ request }) => {
    await demoDelay(150)
    const url = new URL(request.url)
    const query = url.searchParams.get('q')?.toLowerCase()
    const sort = url.searchParams.get('sort') ?? 'created_at'
    const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1
    const sortValue = (runner: (typeof demoState.runners)[number]) =>
      sort === 'name'
        ? runner.name
        : sort === 'status'
          ? runner.status
          : sort === 'last_heartbeat_at'
            ? runner.last_heartbeat_at
            : runner.created_at
    const runners = demoState.runners
      .filter((runner) =>
        query
          ? [runner.id, runner.name, runner.status, runner.registered_by]
              .filter(Boolean)
              .some((value) => value?.toLowerCase().includes(query))
          : true,
      )
      .slice()
      .sort(
        (left, right) =>
          direction *
          String(sortValue(left) ?? '').localeCompare(
            String(sortValue(right) ?? ''),
          ),
      )
    const page = paginate(runners, url.searchParams, 20, 100)
    return HttpResponse.json({
      runners: page.items,
      total: page.total,
      online_total: demoState.runners.filter(
        (runner) => runner.status === 'online' || runner.status === 'busy',
      ).length,
      queued_total: demoState.builds.filter(
        (build) => build.status === 'queued',
      ).length,
      unmatched_queued_total: 0,
    })
  }),

  demoApi.getRunner(async ({ params }) => {
    await demoDelay(150)
    const runner = demoState.runners.find((r) => r.id === params.runner_id)
    if (!runner) return demoNotFound('Runner')
    return HttpResponse.json({ runner })
  }),

  demoApi.deleteRunner(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(request, 'runners:write')
    if (forbidden) return forbidden
    const index = demoState.runners.findIndex((r) => r.id === params.runner_id)
    if (index === -1) return demoNotFound('Runner')
    demoState.runners.splice(index, 1)
    return new HttpResponse(null, { status: 204 })
  }),

  demoApi.updateRunner(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(request, 'runners:write')
    if (forbidden) return forbidden
    const body = await parseBody(request, updateRunnerSchema)
    const runner = demoState.runners.find((r) => r.id === params.runner_id)
    if (!runner) return demoNotFound('Runner')
    if (body.custom_labels) {
      const previous = new Set(runner.custom_labels ?? [])
      const detected = (runner.labels ?? []).filter(
        (label) => !previous.has(label),
      )
      runner.labels = [...new Set([...detected, ...body.custom_labels])].sort()
    }
    Object.assign(runner, body, { updated_at: ago(0) })
    return HttpResponse.json({ runner })
  }),

  http.post(
    '*/v1/runners/:runner_id/caches/purge',
    async ({ params, request }) => {
      await demoDelay(200)
      const forbidden = requireDemoInstancePermission(request, 'runners:write')
      if (forbidden) return forbidden
      const runner = demoState.runners.find((r) => r.id === params.runner_id)
      if (!runner) return demoNotFound('Runner')
      Object.assign(runner, {
        cache_purge_requested_at: ago(0),
        updated_at: ago(0),
      })
      return HttpResponse.json({ runner })
    },
  ),
]
