import { Link, createFileRoute } from '@tanstack/react-router'

import PageHeader from '@/components/page-header'
import PageLayout from '@/components/page-layout'
import { Mono } from '@/components/layout/mono'
import { Stack } from '@/components/layout/stack'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalRequest } from '@/hooks/use-approval-requests'
import {
  APPROVAL_STATUS_LABEL,
  approvalResultOk,
  approvalStatusVariant,
} from '@/lib/approvals'
import { relativeTime } from '@/lib/format-utils'
import { PageMeta } from '@/lib/seo'
import { tokenAbilityLabel } from '@/routes/settings/-api-token-abilities'
import { ApprovalDecision, useDecide } from './-approval-row'

// Notifications and agents link here: /approvals/<id>.
export const Route = createFileRoute('/approvals/$approvalId')({
  staticData: {
    breadcrumb: {
      title: 'Approval',
    },
  },
  component: ApprovalPage,
})

function Detail({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <Item size="sm" role="listitem">
      <ItemContent>
        <ItemDescription>{label}</ItemDescription>
        <ItemTitle className="font-normal">{children}</ItemTitle>
      </ItemContent>
    </Item>
  )
}

function Json({ value }: { value: unknown }) {
  return (
    <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

function ApprovalPage() {
  const { approvalId } = Route.useParams()
  const { data: request, error, refetch } = useApprovalRequest(approvalId)
  const { onDecide, pendingId } = useDecide()

  if (!request) {
    return (
      <PageLayout>
        <PageMeta title="Approval" noindex />
        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>This approval request could not be loaded.</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refetch()}
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <Skeleton className="h-32 w-full" />
        )}
      </PageLayout>
    )
  }

  const decided =
    request.status !== 'pending' && request.decided_by_email
      ? `${APPROVAL_STATUS_LABEL[request.status]} by ${request.decided_by_email} ${relativeTime(request.decided_at ?? request.created_at)}`
      : null

  return (
    <PageLayout>
      <PageMeta title={request.summary} noindex />
      <PageHeader
        title={request.summary}
        actions={
          request.status === 'pending' && request.can_decide ? (
            <ApprovalDecision
              pending={pendingId === request.id}
              onDecide={(approve) => onDecide(request, approve)}
            />
          ) : undefined
        }
        meta={
          <>
            <Badge variant={approvalStatusVariant(request.status)}>
              {APPROVAL_STATUS_LABEL[request.status]}
            </Badge>
            <span>via token {request.token_name}</span>
            <Link
              to="/approvals"
              className="underline-offset-4 hover:text-foreground hover:underline"
            >
              All approvals
            </Link>
          </>
        }
      />

      {request.status === 'pending' && !request.can_decide ? (
        <Alert>
          <AlertDescription>
            Only someone who could do this themselves can approve it.
          </AlertDescription>
        </Alert>
      ) : null}

      <ItemGroup role="list" className="rounded-lg border">
        <Detail label="Call">
          <Mono>
            {request.method} {request.path}
          </Mono>
        </Detail>
        <Detail label="Needs">{tokenAbilityLabel(request.ability)}</Detail>
        <Detail label="Asked by">
          Token {request.token_name} of {request.requested_by_email},{' '}
          {relativeTime(request.created_at)}
        </Detail>
        {request.project_name ? (
          <Detail label="App">{request.project_name}</Detail>
        ) : null}
        <Detail label={decided ? 'Decided' : 'Expires'}>
          {decided ??
            (request.status === 'pending'
              ? new Date(request.expires_at * 1000).toLocaleString()
              : APPROVAL_STATUS_LABEL[request.status])}
        </Detail>
      </ItemGroup>

      {request.request_body != null ? (
        <Stack gap={3} render={<section />}>
          <h2 className="text-sm font-medium">What it sends</h2>
          <Json value={request.request_body} />
        </Stack>
      ) : null}

      {request.result ? (
        <Stack gap={3} render={<section />}>
          <h2 className="text-sm font-medium">
            Result{' '}
            <Badge
              variant={approvalResultOk(request) ? 'success' : 'destructive'}
            >
              HTTP {request.result.status}
            </Badge>
          </h2>
          {request.result.body != null ? (
            <Json value={request.result.body} />
          ) : null}
        </Stack>
      ) : null}
    </PageLayout>
  )
}
