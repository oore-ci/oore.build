import { HttpResponse } from 'msw'
import * as z from 'zod'

import type { AppStoreConnectKeySummary } from '@oore/client/models'
import { requireDemoInstancePermission } from '../authorization'
import { ago } from '../seed'
import {
  DEMO_SHARED_KEY_ID,
  demoState,
  type DemoAppStoreConnectKey,
} from '../state'
import { demoApi } from './api'
import { demoDelay, demoError, demoNotFound } from './helpers'

export { DEMO_SHARED_KEY_ID }

/** Pipelines whose iOS signing uses each shared key, set by the pipelines handlers. */
let countUsage: (keyId: string) => number = () => 0

export function setDemoSharedKeyUsage(counter: (keyId: string) => number) {
  countUsage = counter
}

export function demoSharedKeySummary(
  id: string,
): AppStoreConnectKeySummary | undefined {
  const key = demoState.appStoreConnectKeys.find(
    (candidate) => candidate.id === id,
  )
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

export const storeCredentialHandlers = [
  demoApi.listAppStoreConnectKeys(async () => {
    await demoDelay(120)
    return HttpResponse.json({
      keys: demoState.appStoreConnectKeys.map((key) =>
        demoSharedKeySummary(key.id)!,
      ),
    })
  }),

  demoApi.createAppStoreConnectKey(async ({ request }) => {
    await demoDelay(250)
    const forbidden = requireDemoInstancePermission(
      request,
      'instance_settings:write',
    )
    if (forbidden) return forbidden
    const parsed = createSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError('Check the Key ID, Issuer ID and .p8', 'invalid_input')
    }
    if (
      demoState.appStoreConnectKeys.some((key) => key.name === parsed.data.name)
    ) {
      return demoError(
        `A shared key named '${parsed.data.name}' already exists`,
        'key_exists',
        409,
      )
    }
    const key: DemoAppStoreConnectKey = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      key_id: parsed.data.key_id,
      issuer_id: parsed.data.issuer_id,
      created_at: ago(0),
      updated_at: ago(0),
    }
    demoState.appStoreConnectKeys.push(key)
    return HttpResponse.json(
      { key: demoSharedKeySummary(key.id) },
      { status: 201 },
    )
  }),

  demoApi.updateAppStoreConnectKey(async ({ params, request }) => {
    await demoDelay(250)
    const forbidden = requireDemoInstancePermission(
      request,
      'instance_settings:write',
    )
    if (forbidden) return forbidden
    const key = demoState.appStoreConnectKeys.find(
      (candidate) => candidate.id === params.id,
    )
    if (!key) return demoNotFound('Shared key')
    const parsed = updateSchema.safeParse(await request.json())
    if (!parsed.success) {
      return demoError('Check the Key ID, Issuer ID and .p8', 'invalid_input')
    }
    key.name = parsed.data.name ?? key.name
    key.key_id = parsed.data.key_id ?? key.key_id
    key.issuer_id = parsed.data.issuer_id ?? key.issuer_id
    key.updated_at = ago(0)
    return HttpResponse.json({ key: demoSharedKeySummary(key.id) })
  }),

  demoApi.deleteAppStoreConnectKey(async ({ params, request }) => {
    await demoDelay(200)
    const forbidden = requireDemoInstancePermission(
      request,
      'instance_settings:write',
    )
    if (forbidden) return forbidden
    const index = demoState.appStoreConnectKeys.findIndex(
      (candidate) => candidate.id === params.id,
    )
    if (index < 0) return demoNotFound('Shared key')
    const usage = countUsage(demoState.appStoreConnectKeys[index].id)
    if (usage > 0) {
      return demoError(
        `${usage === 1 ? '1 pipeline uses' : `${usage} pipelines use`} this key. Switch their iOS signing to another key before deleting it.`,
        'key_in_use',
        409,
      )
    }
    demoState.appStoreConnectKeys.splice(index, 1)
    return HttpResponse.json({ ok: true })
  }),
]
