import { createFileRoute } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { InformationCircleIcon } from '@hugeicons/core-free-icons'

import type { ApprovalRequest } from '@oore/client/models'
import PageHeader from '@/components/page-header'
import PageLayout from '@/components/page-layout'
import { Stack } from '@/components/layout/stack'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { ItemGroup } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalRequests } from '@/hooks/use-approval-requests'
import { splitRowVariants } from '@/lib/recipes'
import { PageMeta } from '@/lib/seo'
import { ApprovalRow, useDecide } from './-approval-row'

export const Route = createFileRoute('/approvals/')({
  component: ApprovalsPage,
})

function ApprovalsPage() {
  const query = useApprovalRequests({ limit: 100 })
  const { onDecide, pendingId } = useDecide()
  const requests = query.data?.approval_requests ?? []
  const waiting = requests.filter((request) => request.status === 'pending')
  const recent = requests.filter((request) => request.status !== 'pending')

  const list = (items: Array<ApprovalRequest>) => (
    <ItemGroup role="list" className="rounded-lg border">
      {items.map((request) => (
        <ApprovalRow
          key={request.id}
          request={request}
          pending={pendingId === request.id}
          onDecide={(approve) => onDecide(request, approve)}
        />
      ))}
    </ItemGroup>
  )

  return (
    <PageLayout width="wide">
      <PageMeta title="Approvals" noindex />
      <PageHeader title="Approvals" />

      {query.error ? (
        <Alert variant="destructive">
          <HugeiconsIcon icon={InformationCircleIcon} />
          <AlertDescription className={splitRowVariants()}>
            <span>Failed to load approvals: {query.error.message}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {query.isLoading ? <Skeleton className="h-32 w-full" /> : null}

      {!query.isLoading && !query.error ? (
        <Stack gap={6}>
          <Stack gap={3} render={<section />}>
            <h2 className="text-sm font-medium">
              Waiting{' '}
              <span className="text-muted-foreground">{waiting.length}</span>
            </h2>
            {waiting.length > 0 ? (
              list(waiting)
            ) : (
              <Empty className="border bg-card">
                <EmptyHeader>
                  <EmptyTitle>Nothing is waiting</EmptyTitle>
                  <EmptyDescription>
                    When a token set to ask a person first makes a call, it
                    waits here until someone approves it.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </Stack>
          {recent.length > 0 ? (
            <Stack gap={3} render={<section />}>
              <h2 className="text-sm font-medium">Recent</h2>
              {list(recent)}
            </Stack>
          ) : null}
        </Stack>
      ) : null}
    </PageLayout>
  )
}
