import type { BuildStatus } from '@oore/client/models'
import type { StateName } from '../kit'

/** How a build's status reads as the one state glyph. */
export function buildState(status: BuildStatus): StateName {
  switch (status) {
    case 'succeeded':
      return 'ok'
    case 'running':
    case 'assigned':
      return 'run'
    case 'queued':
    case 'scheduled':
      return 'wait'
    case 'failed':
    case 'timed_out':
    case 'expired':
      return 'bad'
    case 'canceled':
      return 'skip'
  }
}
