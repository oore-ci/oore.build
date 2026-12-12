import {
  BUILD_IDS,
  DEMO_USER_ID,
  NOTIFICATION_CHANNEL_IDS,
  PROJECT_IDS,
  USER_IDS,
  ago,
} from '../seed'
import type {
  NotificationChannel,
  NotificationDelivery,
} from '@oore/client/models'

const D = 86400
const N = NOTIFICATION_CHANNEL_IDS

const channel = (
  id: string,
  name: string,
  channel_type: NotificationChannel['channel_type'],
  events: Array<string>,
  createdDays: number,
  updatedDays: number,
  extra: Partial<NotificationChannel> = {},
): NotificationChannel => ({
  id,
  name,
  channel_type,
  enabled: true,
  events,
  has_url: channel_type !== 'email',
  has_secret: false,
  has_smtp_config: channel_type === 'email',
  slack_mentions: [],
  created_by: DEMO_USER_ID,
  created_at: ago(D * createdDays),
  updated_at: ago(D * updatedDays),
  ...extra,
})

export const demoNotificationChannels: Array<NotificationChannel> = [
  channel(
    N.webhook,
    'Build Failures Webhook',
    'webhook',
    ['failed', 'timed_out'],
    14,
    2,
    {
      has_secret: true,
      url_host: 'hooks.acme-corp.dev',
    },
  ),
  channel(N.mattermost, 'Team Mattermost', 'mattermost', [], 7, 7, {
    url_host: 'chat.acme-corp.dev',
    created_by: USER_IDS.admin,
  }),
  channel(
    N.email,
    'Build Email Alerts',
    'email',
    ['failed', 'timed_out'],
    3,
    3,
    {
      smtp_summary: {
        host: 'smtp.acme-corp.dev',
        port: 587,
        username: 'ci-alerts@acme-corp.dev',
        tls_mode: 'start_tls',
        from_address: 'ci-alerts@acme-corp.dev',
        recipients: [
          'mobile-team@acme-corp.dev',
          'release-leads@acme-corp.dev',
        ],
      },
    },
  ),
  channel(
    N.slack,
    'FlutterShop Slack',
    'slack',
    ['failed', 'rollout_halted', 'release_approval_needed'],
    5,
    1,
    {
      project_id: PROJECT_IDS.flutterShop,
      url_host: 'hooks.slack.com',
      slack_mentions: [
        { identity: 'demo+owner@oore.build', member_id: 'U04OWNER01' },
        { identity: 'octocat', member_id: 'U04OCTOCAT' },
      ],
    },
  ),
]

const delivery = (
  id: string,
  channel_id: string,
  build_id: string,
  event_type: string,
  agoSec: number,
  error?: string,
): NotificationDelivery => {
  const item: NotificationDelivery = {
    id,
    channel_id,
    build_id,
    event_type,
    status: error ? 'failed' : 'delivered',
    attempt_count: error ? 3 : 1,
    created_at: ago(agoSec),
  }
  if (error) item.last_error = error
  else item.delivered_at = ago(agoSec)
  return item
}

export const demoNotificationDeliveries: Array<NotificationDelivery> = [
  delivery(
    'delivery-demo-001',
    N.webhook,
    BUILD_IDS.failed1,
    'failed',
    3600 * 4,
  ),
  delivery(
    'delivery-demo-002',
    N.webhook,
    BUILD_IDS.timedOut1,
    'timed_out',
    3600 * 8,
  ),
  delivery(
    'delivery-demo-003',
    N.webhook,
    BUILD_IDS.failed2,
    'failed',
    D,
    'Connection timed out after 10s',
  ),
  delivery(
    'delivery-demo-004',
    N.mattermost,
    BUILD_IDS.succeeded1,
    'succeeded',
    1800,
  ),
  delivery(
    'delivery-demo-005',
    N.mattermost,
    BUILD_IDS.failed1,
    'failed',
    3600 * 4,
  ),
]
