// Approving or denying a call an agent is waiting to make, with the line
// that says how it went.
import type { ApprovalRequest } from '@oore/client/models'
import { useDecide } from '../data/approval-actions'
import { refusal } from '../data/refusal'
import { useOverlays } from '../kit'

export function useDecision() {
  const overlays = useOverlays()
  const decide = useDecide()
  const settle = async (request: ApprovalRequest, approve: boolean) => {
    try {
      const answer = await decide.mutate({ id: request.id, approve })
      if (!approve) {
        overlays.notify('Denied. The call will not run.')
      } else if (answer.status === 'approved') {
        overlays.notify(`Approved. ${request.summary} ran.`)
      } else {
        overlays.notify('Approved, but the call could not run.')
      }
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not record the decision'))
    }
  }
  return {
    settle,
    /** The request being decided now. */
    deciding: () => (decide.isPending ? decide.variables?.id : undefined),
  }
}
