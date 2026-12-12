import type { ApprovalRequest } from '@oore/client/models'
import { PROJECT_IDS, ago } from '../seed'

const D = 86400
const SHOP = PROJECT_IDS.flutterShop

const approval = (
  id: string,
  status: ApprovalRequest['status'],
  path: string,
  summary: string,
  createdAgo: number,
  extra: Partial<ApprovalRequest> = {},
): ApprovalRequest => ({
  id,
  status,
  ability: 'release_manage',
  method: 'POST',
  path,
  summary,
  token_id: 'token-demo-002',
  token_name: 'Release automation',
  requested_by_email: 'demo+admin@oore.build',
  project_id: SHOP,
  project_name: 'FlutterShop',
  url: `https://ci.oore.build/approvals/${id}`,
  created_at: ago(createdAgo),
  expires_at: ago(createdAgo - D),
  ...extra,
})

/** Calls agents made with tokens set to ask a person first. */
export const demoApprovalRequests: Array<ApprovalRequest> = [
  approval(
    'appr-demo-001',
    'pending',
    '/v1/releases/rel-demo-001/raise',
    'Raise a store release to 50%',
    360,
    {
      request_body: {
        fraction: 0.5,
        reason: 'Crash-free users at 99.8% after 24 hours at 20%.',
      },
    },
  ),
  approval(
    'appr-demo-002',
    'pending',
    `/v1/projects/${SHOP}/promotions`,
    'Promote a build',
    1500,
    {
      request_body: {
        build_id: 'build-demo-007',
        environment_id: 'env-demo-production',
        reason: 'Beta testers signed off on 2.4.0.',
      },
    },
  ),
  approval(
    'appr-demo-003',
    'approved',
    `/v1/projects/${SHOP}/builds`,
    'Start a build',
    3600 * 3,
    {
      ability: 'build',
      request_body: { pipeline_id: 'pipe-demo-001', branch: 'main' },
      token_id: 'token-demo-003',
      token_name: 'Local CLI',
      requested_by_email: 'demo+developer@oore.build',
      decided_by_email: 'demo+developer@oore.build',
      decided_at: ago(3600 * 3 - 120),
      result: {
        status: 200,
        body: {
          build: { id: 'build-demo-001', build_number: 142, status: 'queued' },
        },
      },
    },
  ),
  approval(
    'appr-demo-004',
    'denied',
    '/v1/releases/rel-demo-002/complete',
    'Complete a store release',
    D + 3600,
    {
      decided_by_email: 'demo+owner@oore.build',
      decided_at: ago(D),
    },
  ),
  approval(
    'appr-demo-005',
    'expired',
    '/v1/releases/rel-demo-003/resume',
    'Resume a store release',
    D * 3,
    {
      project_id: PROJECT_IDS.nativePayments,
      project_name: 'NativePayments',
    },
  ),
]
