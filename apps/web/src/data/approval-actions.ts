// Deciding on a call an agent is waiting to make.
import {
  approveApprovalRequest,
  denyApprovalRequest,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

export function useDecide() {
  return useMutation(() => ({
    mutationFn: (sent: { id: string; approve: boolean }) =>
      (sent.approve ? approveApprovalRequest : denyApprovalRequest)({
        client: client(),
        path: { approval_request_id: sent.id },
      }),
    // An approved call can change anything its token may touch.
    onSuccess: () =>
      refresh('Approval Requests', 'Builds', 'Releases', 'Inbox'),
  }))
}
