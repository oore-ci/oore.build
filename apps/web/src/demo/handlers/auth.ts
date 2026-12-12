import { HttpResponse, http } from 'msw'
import * as z from 'zod'
import { demoApi } from './api'
import { ago } from '../seed'
import {
  DEMO_PERSONAS,
  getDemoPersonaFromRequest,
  getDemoSession,
} from '../personas'
import { READ_ONLY_REASON, isDemoMutationAllowed } from '../demo-mode'
import { demoDelay, demoError, json } from './helpers'

const PUBLIC_AUTH_PATHS = new Set([
  '/v1/auth/oidc/start',
  '/v1/auth/oidc/callback',
  '/v1/auth/local/login',
  '/v1/auth/trusted-proxy/login',
])
const emailSchema = z.object({ email: z.string().optional() })

export const authGuardHandlers = [
  http.all(/\/v1\/.*/, ({ request }) => {
    const path = new URL(request.url).pathname
    if (
      path.startsWith('/v1/public/') ||
      path.startsWith('/v1/setup/') ||
      PUBLIC_AUTH_PATHS.has(path)
    ) {
      return
    }
    const token = request.headers
      .get('Authorization')
      ?.replace(/^Bearer\s+/i, '')
    if (DEMO_PERSONAS.some((p) => p.token === token)) return
    return demoError('Authentication required.', 'unauthorized', 401)
  }),
]

export const demoReadOnlyGuardHandlers = [
  http.all(/\/(?:v1|__oore_).*/, ({ request }) => {
    const url = new URL(request.url)
    if (
      isDemoMutationAllowed(
        request.method.toUpperCase(),
        url.pathname,
        url.hostname,
      )
    ) {
      return
    }
    return demoError(READ_ONLY_REASON, 'demo_read_only', 403)
  }),
]

function safeDemoRedirectUri(requestUrl: string): string {
  const req = new URL(requestUrl)
  const fallback = new URL('/auth/callback', req.origin)
  const raw = req.searchParams.get('redirect_uri')?.trim()
  if (!raw) return fallback.toString()
  try {
    const dest = new URL(raw, req.origin)
    return dest.origin === req.origin && dest.pathname === '/auth/callback'
      ? dest.toString()
      : fallback.toString()
  } catch {
    return fallback.toString()
  }
}

export const authHandlers = [
  demoApi.getMe(async ({ request }) => {
    await demoDelay(100)
    const p = getDemoPersonaFromRequest(request)
    return json({
      user: {
        id: p.userId,
        email: p.email,
        display_name: p.displayName,
        role: p.role,
        status: 'active',
        created_at: ago(86400 * 90),
        updated_at: ago(3600),
      },
    })
  }),

  demoApi.logout(async () => {
    await demoDelay(100)
    return json({ ok: true })
  }),

  demoApi.oidcStart(async ({ request }) => {
    await demoDelay(200)
    return json({
      authorization_url: `${safeDemoRedirectUri(request.url)}?code=demo-code&state=demo-state`,
      state: 'demo-state',
    })
  }),

  demoApi.oidcCallback(async () => {
    await demoDelay(300)
    return json(getDemoSession(DEMO_PERSONAS[0]))
  }),

  demoApi.localLogin(async ({ request }) => {
    await demoDelay(150)
    const { email } = emailSchema.parse(await request.json().catch(() => ({})))
    const persona = email
      ? DEMO_PERSONAS.find((p) => p.email === email.trim().toLowerCase())
      : DEMO_PERSONAS[0]
    return persona
      ? HttpResponse.json(getDemoSession(persona))
      : demoError('Invalid demo account.', 'unauthorized', 401)
  }),

  demoApi.trustedProxyLogin(async () => {
    await demoDelay(150)
    return json(getDemoSession(DEMO_PERSONAS[0]))
  }),
]
