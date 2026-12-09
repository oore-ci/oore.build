// Notification channels: where Oore posts what happened, and for which
// events.
import type {
  CreateNotificationChannelRequest,
  NotificationChannel,
  NotificationChannelType,
  NotificationDelivery,
  SmtpTlsMode,
  UpdateNotificationChannelRequest,
} from '@oore/client/models'
import { ago } from './time'

export const KINDS: Array<{ id: NotificationChannelType; title: string }> = [
  { id: 'slack', title: 'Slack' },
  { id: 'mattermost', title: 'Mattermost' },
  { id: 'webhook', title: 'Webhook' },
  { id: 'email', title: 'Email' },
]

export function kindTitle(kind: NotificationChannelType): string {
  return KINDS.find((each) => each.id === kind)?.title ?? kind
}

export function channelKind(id: string): NotificationChannelType | undefined {
  return KINDS.find((each) => each.id === id)?.id
}

export const TLS: Array<{ id: SmtpTlsMode; title: string }> = [
  { id: 'start_tls', title: 'STARTTLS' },
  { id: 'tls', title: 'TLS' },
  { id: 'none', title: 'None' },
]

export const EVENTS = [
  { id: 'build_approval_needed', title: 'Build approval needed' },
  { id: 'succeeded', title: 'Build succeeded' },
  { id: 'failed', title: 'Build failed' },
  { id: 'canceled', title: 'Build canceled' },
  { id: 'timed_out', title: 'Build timed out' },
  { id: 'expired', title: 'Build expired in queue' },
  { id: 'release_uploaded', title: 'Release uploaded' },
  { id: 'release_blocked', title: 'Release blocked' },
  { id: 'release_submitted', title: 'Submitted for review' },
  { id: 'release_approved', title: 'Approved in review' },
  { id: 'release_rejected', title: 'Rejected in review' },
  { id: 'release_live', title: 'Release live' },
  { id: 'release_approval_needed', title: 'Release approval needed' },
  { id: 'rollout_step_raised', title: 'Rollout increased' },
  { id: 'rollout_halted', title: 'Rollout halted' },
  { id: 'rollout_completed', title: 'Rollout complete' },
  { id: 'release_failed', title: 'Release failed' },
  { id: 'qa_feedback', title: 'Tester feedback' },
  { id: 'signing_expiring', title: 'Signing expiring' },
  { id: 'approval_requested', title: 'Agent waiting for approval' },
  { id: 'runner_offline', title: 'Runner offline' },
]

export function eventTitle(id: string): string {
  return EVENTS.find((each) => each.id === id)?.title ?? id.replaceAll('_', ' ')
}

/** Whether a channel gets everything or only what was picked. */
export const SENDS = [
  { id: 'all', title: 'Every event' },
  { id: 'some', title: 'Chosen events' },
]

/** "Every event", "Build failed", "4 events". */
export function eventsLine(channel: Pick<NotificationChannel, 'events'>) {
  const count = channel.events.length
  if (count === 0) return 'Every event'
  return count === 1 ? eventTitle(channel.events[0]) : `${count} events`
}

/** Where a channel posts: the host of its URL, or who gets the email. */
export function target(
  channel: Pick<NotificationChannel, 'smtp_summary' | 'url_host'>,
): string | undefined {
  const to = channel.smtp_summary?.recipients ?? []
  if (to.length > 0) {
    return to.length === 1 ? to[0] : `${to.length} addresses`
  }
  return channel.url_host ?? undefined
}

/** "Slack · Every event · FlutterShop". */
export function channelLine(
  channel: Pick<NotificationChannel, 'channel_type' | 'events'>,
  app: string | undefined,
): string {
  return [kindTitle(channel.channel_type), eventsLine(channel), app]
    .filter(Boolean)
    .join(' · ')
}

/** The form for a channel. Secrets start empty and are sent only if typed. */
export interface ChannelEdit {
  /** The channel being changed; absent for a new one. */
  id?: string
  kind: NotificationChannelType
  name: string
  /** An app's id, or '' for every app. */
  app: string
  sends: string
  events: Array<string>
  url: string
  /** A webhook's signing secret, or Slack's bot token. */
  secret: string
  slackChannel: string
  host: string
  port: number
  username: string
  password: string
  tls: SmtpTlsMode
  from: string
  /** Addresses separated by commas. */
  recipients: string
}

export function newChannel(kind: NotificationChannelType): ChannelEdit {
  return {
    kind,
    name: '',
    app: '',
    sends: 'all',
    events: [],
    url: '',
    secret: '',
    slackChannel: '',
    host: '',
    port: 587,
    username: '',
    password: '',
    tls: 'start_tls',
    from: '',
    recipients: '',
  }
}

export function editChannel(channel: NotificationChannel): ChannelEdit {
  const smtp = channel.smtp_summary
  return {
    ...newChannel(channel.channel_type),
    id: channel.id,
    name: channel.name,
    app: channel.project_id ?? '',
    sends: channel.events.length > 0 ? 'some' : 'all',
    events: channel.events,
    slackChannel: channel.slack_channel_id ?? '',
    host: smtp?.host ?? '',
    port: smtp?.port ?? 587,
    username: smtp?.username ?? '',
    tls: smtp?.tls_mode ?? 'start_tls',
    from: smtp?.from_address ?? '',
    recipients: (smtp?.recipients ?? []).join(', '),
  }
}

function addresses(text: string): Array<string> {
  return text
    .split(/[,\s]+/)
    .map((each) => each.trim())
    .filter(Boolean)
}

/** What stops a channel from being saved, or nothing. */
export function channelError(edit: ChannelEdit): string | undefined {
  if (edit.name.trim() === '') return 'Name the channel'
  if (edit.sends === 'some' && edit.events.length === 0) {
    return 'Choose at least one event'
  }
  if (edit.kind === 'email') {
    if (edit.host.trim() === '') return 'Add the SMTP host'
    if (edit.from.trim() === '') return 'Add the from address'
    if (addresses(edit.recipients).length === 0) return 'Add a recipient'
    return undefined
  }
  // A stored URL stays unless a new one is typed.
  return edit.url.trim() === '' && !edit.id ? 'Add the URL' : undefined
}

function chosen(edit: ChannelEdit): Array<string> {
  return edit.sends === 'all' ? [] : edit.events
}

export function createBody(
  edit: ChannelEdit,
): CreateNotificationChannelRequest {
  const body: CreateNotificationChannelRequest = {
    channel_type: edit.kind,
    name: edit.name.trim(),
    events: chosen(edit),
    project_id: edit.app || undefined,
  }
  if (edit.kind === 'email') {
    return {
      ...body,
      smtp_config: {
        host: edit.host.trim(),
        port: edit.port,
        username: edit.username.trim(),
        password: edit.password,
        tls_mode: edit.tls,
        from_address: edit.from.trim(),
        recipients: addresses(edit.recipients),
      },
    }
  }
  return {
    ...body,
    url: edit.url.trim(),
    secret: edit.kind === 'mattermost' ? undefined : edit.secret || undefined,
    slack_channel_id:
      edit.kind === 'slack' ? edit.slackChannel.trim() || undefined : undefined,
  }
}

export function updateBody(
  edit: ChannelEdit,
): UpdateNotificationChannelRequest {
  const body: UpdateNotificationChannelRequest = {
    name: edit.name.trim(),
    events: chosen(edit),
    // An empty string makes the channel cover every app again.
    project_id: edit.app,
  }
  if (edit.kind === 'email') {
    return {
      ...body,
      smtp_config: {
        host: edit.host.trim(),
        port: edit.port,
        username: edit.username.trim(),
        // Sent only when a new one was typed.
        password: edit.password || undefined,
        tls_mode: edit.tls,
        from_address: edit.from.trim(),
        recipients: addresses(edit.recipients),
      },
    }
  }
  return {
    ...body,
    url: edit.url.trim() || undefined,
    secret: edit.secret || undefined,
    slack_channel_id:
      edit.kind === 'slack' ? edit.slackChannel.trim() : undefined,
  }
}

export function deliveryState(delivery: Pick<NotificationDelivery, 'status'>) {
  if (delivery.status === 'failed') return 'bad' as const
  return delivery.status === 'pending' ? ('wait' as const) : ('ok' as const)
}

/** "2h ago", or "2h ago · 3 tries" once it took more than one. */
export function deliveryLine(
  delivery: Pick<NotificationDelivery, 'attempt_count' | 'created_at'>,
  nowSeconds: number,
): string {
  const when = ago(nowSeconds - delivery.created_at)
  return delivery.attempt_count > 1
    ? `${when} · ${delivery.attempt_count} tries`
    : when
}
