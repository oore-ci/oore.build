import { demoApi } from './api'
import { HttpResponse } from 'msw'
import * as z from 'zod'
import type { UpdateRetentionPolicyRequest } from '@oore/client/models'
import { requireDemoInstancePermission } from '../authorization'
import { demoState } from '../state'
import { demoDelay, nowEpoch, parseBody } from './helpers'

const retentionPolicyRequestSchema = z.toZod<UpdateRetentionPolicyRequest>()(
  z.object({
    enabled: z.boolean(),
    max_age_days: z.number().nullish(),
    max_builds_per_project: z.number().nullish(),
    max_artifact_size_bytes: z.number().nullish(),
    cleanup_target: z.enum(['artifacts_only', 'full']),
    keep_statuses: z.array(z.string()).optional(),
    artifact_ttl_days: z.number().nullish(),
    dry_run: z.boolean().optional(),
    cleanup_interval_secs: z.number().optional(),
  }),
)

export const retentionHandlers = [
  demoApi.getRetentionPolicy(async () => {
    await demoDelay(150)
    return HttpResponse.json({ policy: demoState.retentionPolicy })
  }),

  demoApi.updateRetentionPolicy(async ({ request }) => {
    await demoDelay(300)
    const forbidden = requireDemoInstancePermission(
      request,
      'instance_settings:write',
    )
    if (forbidden) return forbidden
    const body = await parseBody(request, retentionPolicyRequestSchema)
    demoState.retentionPolicy = {
      ...demoState.retentionPolicy,
      ...body,
      updated_at: nowEpoch(),
    }
    return HttpResponse.json({ policy: demoState.retentionPolicy })
  }),

  demoApi.getRetentionLastCleanup(async () => {
    await demoDelay(150)
    return HttpResponse.json({ last_cleanup: demoState.lastCleanup })
  }),
]
