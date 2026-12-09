// The typed client for the active Oore.
import { createOoreClient, type OoreClient } from '@oore/client/client'
import { session } from './session'

/** Throws to refuse a request before it is sent. Demo mode installs one. */
type Guard = (request: Request) => void

let guard: Guard | undefined

export function guardRequests(next: Guard): void {
  guard = next
}

const guardedFetch = async (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  const request = new Request(input, init)
  guard?.(request)
  return globalThis.fetch(request)
}

let cached: { key: string; client: OoreClient } | undefined

/** Tracks the session: read it inside a query's options function. */
export function client(): OoreClient {
  const { instance, token } = session()
  const key = `${instance.baseUrl}\0${token ?? ''}`
  if (cached?.key !== key) {
    cached = {
      key,
      client: createOoreClient({
        baseUrl: instance.baseUrl,
        fetch: guardedFetch,
        token,
      }),
    }
  }
  return cached.client
}

let other: { key: string; client: OoreClient } | undefined

/** A client that carries another token, such as first setup's session. */
export function clientWith(token: string): OoreClient {
  const { baseUrl } = session().instance
  const key = `${baseUrl}\0${token}`
  if (other?.key !== key) {
    other = {
      key,
      client: createOoreClient({ baseUrl, fetch: guardedFetch, token }),
    }
  }
  return other.client
}
