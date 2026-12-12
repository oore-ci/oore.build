import { demoApi } from './api'
import * as z from 'zod'
import type {
  CreateNotificationChannelRequest,
  NotificationChannel,
  UpdateNotificationChannelRequest,
} from '@oore/client/models'
import { demoState } from '../state'
import {
  demoDelay,
  demoNotFound,
  instanceOnly,
  json,
  matchesQuery,
  nowEpoch,
  paginate,
  parseBody,
  uid,
} from './helpers'

const smtpTlsModeSchema = z.enum(['none', 'start_tls', 'tls'])
const smtpConfigSchema = z.object({
  from_address: z.string(),
  host: z.string(),
  password: z.string(),
  port: z.number(),
  recipients: z.array(z.string()),
  tls_mode: smtpTlsModeSchema,
  username: z.string(),
})
const slackMentionsSchema = z.array(
  z.object({ identity: z.string(), member_id: z.string() }),
)
const createChannelSchema = z.toZod<CreateNotificationChannelRequest>()(
  z.object({
    name: z.string(),
    channel_type: z.enum(['webhook', 'mattermost', 'email', 'slack']),
    enabled: z.boolean().optional(),
    events: z.array(z.string()).optional(),
    project_id: z.string().nullish(),
    url: z.string().nullish(),
    secret: z.string().nullish(),
    smtp_config: smtpConfigSchema.nullish(),
    slack_mentions: slackMentionsSchema.optional(),
    slack_channel_id: z.string().nullish(),
  }),
)
const updateChannelSchema = z.toZod<UpdateNotificationChannelRequest>()(
  z.object({
    name: z.string().nullish(),
    enabled: z.boolean().nullish(),
    events: z.array(z.string()).nullish(),
    project_id: z.string().nullish(),
    url: z.string().nullish(),
    secret: z.string().nullish(),
    smtp_config: z
      .object({
        from_address: z.string().nullish(),
        host: z.string().nullish(),
        password: z.string().nullish(),
        port: z.number().nullish(),
        recipients: z.array(z.string()).nullish(),
        tls_mode: smtpTlsModeSchema.nullish(),
        username: z.string().nullish(),
      })
      .nullish(),
    slack_mentions: slackMentionsSchema.nullish(),
    slack_channel_id: z.string().nullish(),
  }),
)

function urlHost(value?: string | null): string | undefined {
  if (!value) return undefined
  try {
    return new URL(value).host
  } catch {
    return undefined
  }
}

const listedChannel = ({
  url_host: _u,
  smtp_summary: _s,
  ...channel
}: NotificationChannel): NotificationChannel => channel

export const notificationHandlers = [
  demoApi.listNotificationChannels(async ({ request }) => {
    await demoDelay(150)
    const sp = new URL(request.url).searchParams
    const query = sp.get('q')
    const sort = sp.get('sort') ?? 'name'
    const dir = sp.get('direction') === 'desc' ? -1 : 1
    const sortVal = (c: NotificationChannel) =>
      String(
        sort === 'type'
          ? c.channel_type
          : sort === 'status'
            ? c.enabled
            : sort === 'updated_at'
              ? c.updated_at
              : c.name,
      )
    const channels = demoState.notificationChannels
      .filter((c) => matchesQuery(query, [c.name, c.channel_type, ...c.events]))
      .sort((a, b) => dir * sortVal(a).localeCompare(sortVal(b)))
    const page = paginate(channels, sp, 20, 100)
    return json({ channels: page.items.map(listedChannel), total: page.total })
  }),

  demoApi.createNotificationChannel(
    instanceOnly('instance_settings:write', 300, async ({ request }) => {
      const body = await parseBody(request, createChannelSchema)
      const now = nowEpoch()
      const smtp = body.smtp_config
      const channel: NotificationChannel = {
        id: uid('notif-demo'),
        name: body.name,
        channel_type: body.channel_type,
        enabled: body.enabled ?? true,
        events: body.events ?? [],
        project_id: body.project_id || undefined,
        has_url: !!body.url,
        has_secret: !!body.secret,
        has_smtp_config: !!smtp,
        url_host: urlHost(body.url),
        smtp_summary: smtp
          ? {
              host: smtp.host,
              port: smtp.port,
              username: smtp.username,
              tls_mode: smtp.tls_mode,
              from_address: smtp.from_address,
              recipients: smtp.recipients,
            }
          : undefined,
        slack_mentions: body.slack_mentions ?? [],
        slack_channel_id: body.slack_channel_id || undefined,
        created_by: 'usr-demo-owner-001',
        created_at: now,
        updated_at: now,
      }
      demoState.notificationChannels.push(channel)
      return json({ channel }, 201)
    }),
  ),

  demoApi.getNotificationChannel(async ({ params }) => {
    await demoDelay(150)
    const channel = demoState.notificationChannels.find(
      (c) => c.id === params.id,
    )
    return channel ? json({ channel }) : demoNotFound('Channel')
  }),

  demoApi.updateNotificationChannel(
    instanceOnly(
      'instance_settings:write',
      300,
      async ({ params, request }) => {
        const idx = demoState.notificationChannels.findIndex(
          (c) => c.id === params.id,
        )
        if (idx === -1) return demoNotFound('Channel')
        const body = await parseBody(request, updateChannelSchema)
        const prev = demoState.notificationChannels[idx]
        const s = body.smtp_config
        const ps = prev.smtp_summary
        const updated: NotificationChannel = {
          ...prev,
          name: body.name ?? prev.name,
          enabled: body.enabled ?? prev.enabled,
          events: body.events ?? prev.events,
          project_id:
            body.project_id === undefined
              ? prev.project_id
              : body.project_id || undefined,
          has_url: body.url ? true : prev.has_url,
          has_secret: body.secret ? true : prev.has_secret,
          has_smtp_config: s ? true : prev.has_smtp_config,
          url_host: urlHost(body.url) ?? prev.url_host,
          smtp_summary:
            s && ps
              ? {
                  host: s.host ?? ps.host,
                  port: s.port ?? ps.port,
                  username: s.username ?? ps.username,
                  tls_mode: s.tls_mode ?? ps.tls_mode,
                  from_address: s.from_address ?? ps.from_address,
                  recipients: s.recipients ?? ps.recipients,
                }
              : ps,
          slack_mentions: body.slack_mentions ?? prev.slack_mentions,
          slack_channel_id:
            body.slack_channel_id == null
              ? prev.slack_channel_id
              : body.slack_channel_id || undefined,
          updated_at: nowEpoch(),
        }
        demoState.notificationChannels[idx] = updated
        return json({ channel: updated })
      },
    ),
  ),

  demoApi.deleteNotificationChannel(
    instanceOnly('instance_settings:write', 300, ({ params }) => {
      const idx = demoState.notificationChannels.findIndex(
        (c) => c.id === params.id,
      )
      if (idx === -1) return demoNotFound('Channel')
      demoState.notificationChannels.splice(idx, 1)
      demoState.notificationDeliveries =
        demoState.notificationDeliveries.filter(
          (d) => d.channel_id !== params.id,
        )
      return json({ deleted: true })
    }),
  ),

  demoApi.testNotificationChannel(
    instanceOnly('instance_settings:write', 500, ({ params }) =>
      demoState.notificationChannels.some((c) => c.id === params.id)
        ? json({ success: true })
        : demoNotFound('Channel'),
    ),
  ),

  demoApi.listNotificationDeliveries(async ({ params }) => {
    await demoDelay(150)
    const deliveries = demoState.notificationDeliveries
      .filter((d) => d.channel_id === params.id)
      .sort((a, b) => b.created_at - a.created_at)
    return json({ deliveries, total: deliveries.length })
  }),
]
