import type {
  ApprovalRequest,
  ApprovalRequestStatus,
} from '@oore/client/models'
import type { BadgeVariant } from '@/components/ui/badge'

export const APPROVAL_STATUS_LABEL = {
  pending: 'Waiting',
  running: 'Running',
  approved: 'Approved',
  failed: 'Failed',
  denied: 'Denied',
  expired: 'Expired',
} satisfies Record<ApprovalRequestStatus, string>

export function approvalStatusVariant(
  status: ApprovalRequestStatus,
): BadgeVariant {
  switch (status) {
    case 'pending':
      return 'warning'
    case 'running':
      return 'info'
    case 'approved':
      return 'success'
    case 'failed':
      return 'destructive'
    default:
      return 'secondary'
  }
}

/** "via token release-agent · FlutterShop · dana@example.com" */
export function approvalOrigin(request: ApprovalRequest): string {
  return [
    `via token ${request.token_name}`,
    request.project_name,
    request.requested_by_email,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Whether the call it held ran and answered with success. */
export function approvalResultOk(request: ApprovalRequest): boolean {
  const status = request.result?.status ?? 0
  return status >= 200 && status < 300
}
