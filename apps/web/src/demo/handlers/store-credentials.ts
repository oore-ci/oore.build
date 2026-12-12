import * as z from 'zod'
import type { AppStoreConnectKeySummary } from '@oore/client/models'
import { ago } from '../seed'
import {
  DEMO_SHARED_KEY_ID,
  demoState,
  type DemoAppStoreConnectKey,
} from '../state'
import { demoApi } from './api'
import {
  demoDelay,
  demoError,
  demoNotFound,
  instanceOnly,
  json,
  safeParseBody,
} from './helpers'

export { DEMO_SHARED_KEY_ID }

let countUsage: (keyId: string) => number = () => 0
export const setDemoSharedKeyUsage = (counter: (keyId: string) => number) => {
  countUsage = counter
}

export function demoSharedKeySummary(
  id: string,
): AppStoreConnectKeySummary | undefined {
  const key = demoState.appStoreConnectKeys.find((c) => c.id === id)
  return key ? { ...key, pipeline_count: countUsage(id) } : undefined
}

const identifier = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]+$/)
const createSchema = z.object({
  name: z.string().trim().min(1).max(64),
  key_id: identifier,
  issuer_id: identifier,
  private_key_base64: z.string().min(1),
})
const updateSchema = createSchema.partial()
const BAD_KEY_MSG = 'Check the Key ID, Issuer ID and .p8'

export const storeCredentialHandlers = [
  demoApi.listAppStoreConnectKeys(async () => {
    await demoDelay(120)
    return json({
      keys: demoState.appStoreConnectKeys.map((k) =>
        demoSharedKeySummary(k.id)!,
      ),
    })
  }),

  demoApi.createAppStoreConnectKey(
    instanceOnly('instance_settings:write', 250, async ({ request }) => {
      const parsed = await safeParseBody(
        request,
        createSchema,
        'invalid_input',
        BAD_KEY_MSG,
      )
      if ('error' in parsed) return parsed.error
      if (
        demoState.appStoreConnectKeys.some((k) => k.name === parsed.data.name)
      ) {
        return demoError(
          `A shared key named '${parsed.data.name}' already exists`,
          'key_exists',
          409,
        )
      }
      const now = ago(0)
      const key: DemoAppStoreConnectKey = {
        id: crypto.randomUUID(),
        name: parsed.data.name,
        key_id: parsed.data.key_id,
        issuer_id: parsed.data.issuer_id,
        created_at: now,
        updated_at: now,
      }
      demoState.appStoreConnectKeys.push(key)
      return json({ key: demoSharedKeySummary(key.id) }, 201)
    }),
  ),

  demoApi.updateAppStoreConnectKey(
    instanceOnly(
      'instance_settings:write',
      250,
      async ({ params, request }) => {
        const key = demoState.appStoreConnectKeys.find(
          (c) => c.id === params.id,
        )
        if (!key) return demoNotFound('Shared key')
        const parsed = await safeParseBody(
          request,
          updateSchema,
          'invalid_input',
          BAD_KEY_MSG,
        )
        if ('error' in parsed) return parsed.error
        key.name = parsed.data.name ?? key.name
        key.key_id = parsed.data.key_id ?? key.key_id
        key.issuer_id = parsed.data.issuer_id ?? key.issuer_id
        key.updated_at = ago(0)
        return json({ key: demoSharedKeySummary(key.id) })
      },
    ),
  ),

  demoApi.deleteAppStoreConnectKey(
    instanceOnly('instance_settings:write', 200, ({ params }) => {
      const idx = demoState.appStoreConnectKeys.findIndex(
        (c) => c.id === params.id,
      )
      if (idx < 0) return demoNotFound('Shared key')
      const usage = countUsage(demoState.appStoreConnectKeys[idx].id)
      if (usage > 0) {
        return demoError(
          `${usage === 1 ? '1 pipeline uses' : `${usage} pipelines use`} this key. Switch their iOS signing to another key before deleting it.`,
          'key_in_use',
          409,
        )
      }
      demoState.appStoreConnectKeys.splice(idx, 1)
      return json({ ok: true })
    }),
  ),
]
