import { Link } from '@tanstack/react-router'

import type { ApprovalRequest } from '@oore/client/models'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import {
  APPROVAL_STATUS_LABEL,
  approvalOrigin,
  approvalStatusVariant,
} from '@/lib/approvals'
import { relativeTime } from '@/lib/format-utils'
import { useDecideApprovalRequest } from '@/hooks/use-approval-requests'
import { getApiErrorMessage } from '@/lib/api-client/api-error'
import { toast } from '@/lib/toast'

/** Approve and deny, for a request the viewer may decide on. */
export function ApprovalDecision({
  onDecide,
  pending,
}: {
  onDecide: (approve: boolean) => void
  pending: boolean
}) {
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => onDecide(false)}
      >
        Deny
      </Button>
      <Button size="sm" disabled={pending} onClick={() => onDecide(true)}>
        {pending ? <Spinner data-icon="inline-start" /> : null}
        Approve
      </Button>
    </>
  )
}

export function ApprovalRow({
  onDecide,
  pending,
  request,
}: {
  onDecide: (approve: boolean) => void
  pending: boolean
  request: ApprovalRequest
}) {
  const when =
    request.status === 'pending'
      ? `asked ${relativeTime(request.created_at)}`
      : request.decided_by_email
        ? `${APPROVAL_STATUS_LABEL[request.status].toLowerCase()} by ${request.decided_by_email} ${relativeTime(request.decided_at ?? request.created_at)}`
        : relativeTime(request.expires_at)
  return (
    <Item size="sm" role="listitem" className="flex-wrap gap-y-2">
      <ItemContent className="min-w-56">
        <ItemTitle>
          <Link
            to="/approvals/$approvalId"
            params={{ approvalId: request.id }}
            className="underline-offset-4 hover:underline"
          >
            {request.summary}
          </Link>
        </ItemTitle>
        <ItemDescription>
          {approvalOrigin(request)} · {when}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {request.status === 'pending' && request.can_decide ? (
          <ApprovalDecision onDecide={onDecide} pending={pending} />
        ) : (
          <Badge variant={approvalStatusVariant(request.status)}>
            {APPROVAL_STATUS_LABEL[request.status]}
          </Badge>
        )}
      </ItemActions>
    </Item>
  )
}

export function useDecide() {
  const decide = useDecideApprovalRequest()
  function onDecide(request: ApprovalRequest, approve: boolean) {
    decide.mutate(
      { id: request.id, approve },
      {
        onSuccess: (answer) => {
          if (!approve) {
            toast.success('Denied. The call will not run.')
          } else if (answer.status === 'approved') {
            toast.success(`Approved. ${request.summary} ran.`)
          } else {
            toast.error('Approved, but the call could not run.')
          }
        },
        onError: (error) => toast.error(getApiErrorMessage(error, {})),
      },
    )
  }
  return {
    onDecide,
    pendingId: decide.isPending ? decide.variables.id : null,
  }
}
