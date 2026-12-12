import type { ApprovalRequest } from '@oore/client/models'
import { demoApi } from './api'
import { getDemoPersonaFromRequest } from '../personas'
import { ago } from '../seed'
import { demoState } from '../state'
import {
  type DemoCtx,
  demoDelay,
  demoError,
  demoNotFound,
  json,
  paginate,
} from './helpers'

type Persona = ReturnType<typeof getDemoPersonaFromRequest>

/** People approve calls they could make themselves. */
const canDecide = (p: Persona, r: ApprovalRequest) =>
  r.status === 'pending' &&
  (p.role === 'owner' ||
    p.role === 'admin' ||
    (p.role === 'developer' && r.ability === 'build'))

const canSee = (p: Persona, r: ApprovalRequest) =>
  p.role === 'owner' ||
  p.role === 'admin' ||
  r.requested_by_email === p.email ||
  canDecide(p, r)

const view = (p: Persona, r: ApprovalRequest): ApprovalRequest => ({
  ...r,
  can_decide: canDecide(p, r),
})

const findVisible = (p: Persona, id: string) => {
  const r = demoState.approvalRequests.find((c) => c.id === id)
  return r && canSee(p, r) ? r : undefined
}

const decide =
  (approve: boolean) =>
  async ({ params, request }: DemoCtx) => {
    await demoDelay(300)
    const p = getDemoPersonaFromRequest(request)
    const found = findVisible(p, String(params.approval_request_id))
    if (!found) return demoNotFound('Approval request')
    if (found.status !== 'pending') {
      return demoError(
        'This request was already approved, denied or expired',
        'approval_request_not_pending',
        409,
      )
    }
    if (!canDecide(p, found)) {
      return demoError(
        'You cannot do this yourself, so you cannot approve it',
        'approval_not_allowed',
        403,
      )
    }
    found.status = approve ? 'approved' : 'denied'
    found.decided_by_email = p.email
    found.decided_at = ago(0)
    if (approve) found.result = { status: 200, body: { ok: true } }
    return json(view(p, found))
  }

export const approvalRequestHandlers = [
  demoApi.listApprovalRequests(async ({ request }) => {
    await demoDelay(150)
    const p = getDemoPersonaFromRequest(request)
    const sp = new URL(request.url).searchParams
    const status = sp.get('status')
    const visible = demoState.approvalRequests
      .filter(
        (r) =>
          canSee(p, r) && (!status || status === 'all' || r.status === status),
      )
      .sort(
        (a, b) =>
          Number(b.status === 'pending') - Number(a.status === 'pending') ||
          b.created_at - a.created_at,
      )
    const page = paginate(visible, sp, 50, 100)
    return json({
      approval_requests: page.items.map((r) => view(p, r)),
      total: page.total,
    })
  }),

  demoApi.getApprovalRequest(async ({ params, request }) => {
    await demoDelay(120)
    const p = getDemoPersonaFromRequest(request)
    const found = findVisible(p, String(params.approval_request_id))
    return found ? json(view(p, found)) : demoNotFound('Approval request')
  }),

  demoApi.approveApprovalRequest(decide(true)),
  demoApi.denyApprovalRequest(decide(false)),
]
