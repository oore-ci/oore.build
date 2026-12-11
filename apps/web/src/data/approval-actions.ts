// Deciding on a call an agent is waiting to make.
import {
  approveApprovalRequest,
  denyApprovalRequest,
} from '@oore/client/operations'
import { client } from './client'
import { mutateAction } from './refresh'

export function useDecide() {
  return mutateAction(
    (sent: { id: string; approve: boolean }) =>
      (sent.approve ? approveApprovalRequest : denyApprovalRequest)({
        client: client(),
        path: { approval_request_id: sent.id },
      }),
    // An approved call can change anything its token may touch.
    'Approval Requests',
    'Builds',
    'Releases',
    'Inbox',
  )
}
