import { demoApi } from './api'
import { HttpResponse, delay } from 'msw'
import type { ApprovalRequest } from '@oore/client/models'
import { getDemoPersonaFromRequest } from '../personas'
import { ago } from '../seed'
import { demoState } from '../state'

type Persona = ReturnType<typeof getDemoPersonaFromRequest>

/** People approve calls they could make themselves. */
function canDecide(persona: Persona, request: ApprovalRequest) {
  if (request.status !== 'pending') return false
  if (persona.role === 'owner' || persona.role === 'admin') return true
  return persona.role === 'developer' && request.ability === 'build'
}

function canSee(persona: Persona, request: ApprovalRequest) {
  if (persona.role === 'owner' || persona.role === 'admin') return true
  return (
    request.requested_by_email === persona.email || canDecide(persona, request)
  )
}

function view(persona: Persona, request: ApprovalRequest): ApprovalRequest {
  return { ...request, can_decide: canDecide(persona, request) }
}

function notFound() {
  return HttpResponse.json(
    { error: 'Approval request not found', code: 'not_found' },
    { status: 404 },
  )
}

function decide(approve: boolean) {
  return async ({
    params,
    request,
  }: {
    params: { approval_request_id: string }
    request: Request
  }) => {
    await delay(300)
    const persona = getDemoPersonaFromRequest(request)
    const found = demoState.approvalRequests.find(
      (candidate) => candidate.id === params.approval_request_id,
    )
    if (!found || !canSee(persona, found)) return notFound()
    if (found.status !== 'pending') {
      return HttpResponse.json(
        {
          error: 'This request was already approved, denied or expired',
          code: 'approval_request_not_pending',
        },
        { status: 409 },
      )
    }
    if (!canDecide(persona, found)) {
      return HttpResponse.json(
        {
          error: 'You cannot do this yourself, so you cannot approve it',
          code: 'approval_not_allowed',
        },
        { status: 403 },
      )
    }
    found.status = approve ? 'approved' : 'denied'
    found.decided_by_email = persona.email
    found.decided_at = ago(0)
    if (approve) found.result = { status: 200, body: { ok: true } }
    return HttpResponse.json(view(persona, found))
  }
}

export const approvalRequestHandlers = [
  demoApi.listApprovalRequests(async ({ request }) => {
    await delay(150)
    const persona = getDemoPersonaFromRequest(request)
    const url = new URL(request.url)
    const status = url.searchParams.get('status')
    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 100)
    const visible = demoState.approvalRequests
      .filter((candidate) => canSee(persona, candidate))
      .filter((candidate) =>
        status && status !== 'all' ? candidate.status === status : true,
      )
      .slice()
      .sort(
        (left, right) =>
          Number(right.status === 'pending') -
            Number(left.status === 'pending') ||
          right.created_at - left.created_at,
      )
    return HttpResponse.json({
      approval_requests: visible
        .slice(0, limit)
        .map((candidate) => view(persona, candidate)),
      total: visible.length,
    })
  }),

  demoApi.getApprovalRequest(async ({ params, request }) => {
    await delay(120)
    const persona = getDemoPersonaFromRequest(request)
    const found = demoState.approvalRequests.find(
      (candidate) => candidate.id === params.approval_request_id,
    )
    if (!found || !canSee(persona, found)) return notFound()
    return HttpResponse.json(view(persona, found))
  }),

  demoApi.approveApprovalRequest(decide(true)),
  demoApi.denyApprovalRequest(decide(false)),
]
