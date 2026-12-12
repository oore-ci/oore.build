import * as z from 'zod'
import type {
  BuildExplanation,
  UpdateAiSettingsRequest,
} from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { demoState } from '../state'
import { demoExplanationAnswers } from '../data/ai-explanations'
import {
  buildOnly,
  demoDelay,
  demoError,
  instanceOnly,
  json,
  nowEpoch,
  parseBody,
} from './helpers'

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

function settle(explanation: BuildExplanation): BuildExplanation {
  if (
    explanation.status !== 'pending' ||
    Date.now() / 1000 - explanation.requested_at < ANSWER_MS / 1000
  ) {
    return explanation
  }
  const answer = demoExplanationAnswers.get(explanation.build_id)
  const settled: BuildExplanation = answer
    ? { ...explanation, ...answer, status: 'ready', finished_at: nowEpoch() }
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
    return json({
      auth_mode: 'local',
      setup_state: demoState.setupStatus.state,
      features,
    })
  }),

  demoApi.getAiSettings(
    instanceOnly('instance_settings:read', 120, () =>
      json(demoState.aiSettings),
    ),
  ),

  demoApi.updateAiSettings(
    instanceOnly('instance_settings:write', 200, async ({ request }) => {
      if (getDemoPersonaFromRequest(request).role !== 'owner') {
        return demoError(
          'Only the owner can change AI settings',
          'ai_owner_required',
          403,
        )
      }
      const body = await parseBody(request, updateSchema)
      const cur = demoState.aiSettings
      const provider = body.provider ?? cur.provider
      const moved =
        provider !== cur.provider ||
        (body.base_url != null && body.base_url !== (cur.base_url ?? ''))
      const key = body.api_key?.trim()
      const has_api_key = key
        ? true
        : key === '' || moved
          ? false
          : cur.has_api_key
      const next = {
        ...cur,
        enabled: body.enabled ?? cur.enabled,
        auto_explain: body.auto_explain ?? cur.auto_explain,
        provider,
        model: body.model ?? cur.model,
        base_url:
          body.base_url != null
            ? body.base_url || null
            : provider !== cur.provider
              ? null
              : cur.base_url,
        has_api_key,
        api_key_last4: key
          ? key.slice(-4)
          : has_api_key
            ? cur.api_key_last4
            : null,
        updated_at: nowEpoch(),
      }
      if (next.enabled && next.provider === 'anthropic' && !next.has_api_key) {
        return demoError(
          'Add an Anthropic API key first',
          'ai_api_key_required',
        )
      }
      if (next.enabled && next.provider !== 'anthropic' && !next.base_url) {
        return demoError('Enter the API address first', 'ai_base_url_required')
      }
      demoState.aiSettings = next
      return json(next)
    }),
  ),

  demoApi.getBuildExplanation(async ({ params }) => {
    await demoDelay(100)
    const exp = demoState.buildExplanations[String(params.build_id)]
    return exp
      ? json(settle(exp))
      : demoError(
          'This build has not been explained',
          'explanation_not_found',
          404,
        )
  }),

  demoApi.explainBuild(
    buildOnly('builds:write', 150, async ({ request }, build) => {
      const text = await request.text()
      const { refresh = false } = text
        ? explainSchema.parse(JSON.parse(text))
        : {}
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
      const existing = demoState.buildExplanations[build.id]
      if (existing && (existing.status === 'pending' || !refresh)) {
        const settled = settle(existing)
        return json(settled, settled.status === 'pending' ? 202 : 200)
      }
      const pending: BuildExplanation = {
        build_id: build.id,
        status: 'pending',
        provider: demoState.aiSettings.provider,
        model: demoState.aiSettings.model,
        requested_by: getDemoPersonaFromRequest(request).userId,
        requested_at: nowEpoch(),
      }
      demoState.buildExplanations[build.id] = pending
      demoState.aiSettings = {
        ...demoState.aiSettings,
        calls_today: demoState.aiSettings.calls_today + 1,
      }
      return json(pending, 202)
    }),
  ),
]
