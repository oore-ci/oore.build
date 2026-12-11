import { HttpResponse } from 'msw'
import * as z from 'zod'
import type {
  BuildExplanation,
  UpdateAiSettingsRequest,
} from '@oore/client/models'

import { demoApi } from './api'
import { requireDemoInstancePermission } from '../authorization'
import { getDemoPersonaFromRequest } from '../personas'
import { demoState } from '../state'
import { demoExplanationAnswers } from '../data/ai-explanations'
import {
  demoDelay,
  demoError,
  nowEpoch,
  parseBody,
  requireBuildPermission,
} from './helpers'

/** How long the demo model takes to answer. */
const ANSWER_MS = 3500

const updateSchema = z.toZod<UpdateAiSettingsRequest>()(
  z.object({
    enabled: z.boolean().nullish(),
    auto_explain: z.boolean().nullish(),
    provider: z.enum(['anthropic', 'openai_compatible']).nullish(),
    model: z.string().nullish(),
    base_url: z.string().nullish(),
    api_key: z.string().nullish(),
  }),
)

const explainSchema = z.object({ refresh: z.boolean().optional() })

/** A pending explanation becomes ready once the demo model has answered. */
function settle(explanation: BuildExplanation): BuildExplanation {
  if (
    explanation.status !== 'pending' ||
    Date.now() / 1000 - explanation.requested_at < ANSWER_MS / 1000
  ) {
    return explanation
  }
  const answer = demoExplanationAnswers.get(explanation.build_id)
  const settled: BuildExplanation = answer
    ? {
        ...explanation,
        ...answer,
        status: 'ready',
        finished_at: nowEpoch(),
      }
    : {
        ...explanation,
        status: 'failed',
        finished_at: nowEpoch(),
        error: {
          code: 'ai_provider_error',
          message: 'The demo has no explanation for this build.',
        },
      }
  demoState.buildExplanations[explanation.build_id] = settled
  return settled
}

export const aiHandlers = [
  demoApi.getInstanceMeta(async () => {
    await demoDelay(80)
    const features = ['diagnosis', 'log_filters', 'error_hints']
    if (demoState.preferences.mcp_enabled) features.push('mcp')
    if (demoState.aiSettings.enabled) features.push('ai_explain')
    return HttpResponse.json({
      auth_mode: 'local',
      setup_state: demoState.setupStatus.state,
      features,
    })
  }),

  demoApi.getAiSettings(async ({ request }) => {
    const forbidden = requireDemoInstancePermission(
      request,
      'instance_settings:read',
    )
    if (forbidden) return forbidden
    await demoDelay(120)
    return HttpResponse.json(demoState.aiSettings)
  }),

  demoApi.updateAiSettings(async ({ request }) => {
    const forbidden = requireDemoInstancePermission(
      request,
      'instance_settings:write',
    )
    if (forbidden) return forbidden
    if (getDemoPersonaFromRequest(request).role !== 'owner') {
      return demoError(
        'Only the owner can change AI settings',
        'ai_owner_required',
        403,
      )
    }
    const body = await parseBody(request, updateSchema)
    await demoDelay(200)
    const current = demoState.aiSettings
    const provider = body.provider ?? current.provider
    const moved =
      provider !== current.provider ||
      (body.base_url != null && body.base_url !== (current.base_url ?? ''))
    const key = body.api_key?.trim()
    const hasKey = key
      ? true
      : key === '' || moved
        ? false
        : current.has_api_key
    const next = {
      ...current,
      enabled: body.enabled ?? current.enabled,
      auto_explain: body.auto_explain ?? current.auto_explain,
      provider,
      model: body.model ?? current.model,
      base_url:
        body.base_url != null
          ? body.base_url || null
          : provider !== current.provider
            ? null
            : current.base_url,
      has_api_key: hasKey,
      api_key_last4: key
        ? key.slice(-4)
        : hasKey
          ? current.api_key_last4
          : null,
      updated_at: nowEpoch(),
    }
    // The daemon refuses to turn on a provider it cannot call.
    if (next.enabled && next.provider === 'anthropic' && !next.has_api_key) {
      return demoError('Add an Anthropic API key first', 'ai_api_key_required')
    }
    if (next.enabled && next.provider !== 'anthropic' && !next.base_url) {
      return demoError('Enter the API address first', 'ai_base_url_required')
    }
    demoState.aiSettings = next
    return HttpResponse.json(next)
  }),

  demoApi.getBuildExplanation(async ({ params }) => {
    await demoDelay(100)
    const buildId = String(params.build_id)
    const explanation = demoState.buildExplanations[buildId]
    if (!explanation) {
      return demoError(
        'This build has not been explained',
        'explanation_not_found',
        404,
      )
    }
    return HttpResponse.json(settle(explanation))
  }),

  demoApi.explainBuild(async ({ params, request }) => {
    const buildId = String(params.build_id)
    const access = requireBuildPermission(request, buildId, 'builds:write')
    if ('denied' in access) return access.denied
    const { build } = access
    const text = await request.text()
    const { refresh = false } = text
      ? explainSchema.parse(JSON.parse(text))
      : {}
    await demoDelay(150)
    if (!demoState.aiSettings.enabled) {
      return demoError(
        'AI explanations are off. The owner can turn them on in Settings > General.',
        'ai_not_enabled',
        409,
      )
    }
    if (build.status !== 'failed' && build.status !== 'timed_out') {
      return demoError(
        'Only failed or timed out builds can be explained',
        'build_not_failed',
        409,
      )
    }
    const existing = demoState.buildExplanations[buildId]
    if (existing && (existing.status === 'pending' || !refresh)) {
      const settled = settle(existing)
      return HttpResponse.json(settled, {
        status: settled.status === 'pending' ? 202 : 200,
      })
    }
    const pending: BuildExplanation = {
      build_id: buildId,
      status: 'pending',
      provider: demoState.aiSettings.provider,
      model: demoState.aiSettings.model,
      requested_by: getDemoPersonaFromRequest(request).userId,
      requested_at: nowEpoch(),
    }
    demoState.buildExplanations[buildId] = pending
    demoState.aiSettings = {
      ...demoState.aiSettings,
      calls_today: demoState.aiSettings.calls_today + 1,
    }
    return HttpResponse.json(pending, { status: 202 })
  }),
]
