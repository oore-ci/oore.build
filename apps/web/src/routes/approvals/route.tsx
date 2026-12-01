import { Outlet, createFileRoute } from '@tanstack/react-router'

import {
  getActiveInstanceOrRedirect,
  requireAuthOrRedirect,
} from '@/lib/instance-context'

export const Route = createFileRoute('/approvals')({
  staticData: {
    breadcrumb: {
      title: 'Approvals',
    },
  },
  beforeLoad: (context) => {
    const instance = getActiveInstanceOrRedirect()
    requireAuthOrRedirect(instance.id, context)
  },
  component: Outlet,
})
