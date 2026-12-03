import { lazy, Suspense, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { BotIcon, UserAdd01Icon } from '@hugeicons/core-free-icons'

import { Button } from '@/components/ui/button'

const loadInviteUserDialog = () => import('./-invite-user-dialog')
const InviteUserDialog = lazy(loadInviteUserDialog)
const ServiceAccountDialog = lazy(() => import('./-service-account-dialog'))

export function NewServiceAccountAction() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <HugeiconsIcon icon={BotIcon} data-icon="inline-start" aria-hidden />
        New service account
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <ServiceAccountDialog open onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  )
}

export function InviteUserAction() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <HugeiconsIcon
          icon={UserAdd01Icon}
          data-icon="inline-start"
          aria-hidden
        />
        Invite user
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <InviteUserDialog open onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  )
}
