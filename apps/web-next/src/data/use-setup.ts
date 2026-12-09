// What the daemon says about first setup.
import {
  getSetupStatusOptions,
  getSetupSummaryOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo } from 'solid-js'
import { scoped, spared, unsigned } from './cache'
import { client, clientWith } from './client'
import { setupSession } from './setup-session'

const POLL_MS = 3000

/** Asked again every few seconds: the terminal moves setup on too. */
export function useSetupStatus() {
  return useQuery(() => ({
    ...spared(unsigned(scoped(getSetupStatusOptions({ client: client() })))),
    refetchInterval: POLL_MS,
  }))
}

/** What setup has stored so far. Mount it once there is a setup session. */
export function useSetupSummary() {
  const token = createMemo(() => setupSession()?.token)
  return useQuery(() => {
    const held = token()
    return spared(
      unsigned(
        scoped(
          getSetupSummaryOptions({
            client: held ? clientWith(held) : client(),
          }),
        ),
      ),
    )
  })
}

/**
 * What setup has stored, without waiting for it: a step shows at once and
 * fills in. `null` when the daemon would not say.
 */
export function useStoredSetup() {
  const summary = useSetupSummary()
  return () => (summary.isSuccess ? summary.data : undefined)
}
