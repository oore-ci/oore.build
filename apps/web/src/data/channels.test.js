import { describe, expect, test } from 'bun:test'
import {
  channelError,
  channelLine,
  createBody,
  deliveryLine,
  editChannel,
  eventsLine,
  newChannel,
  target,
  updateBody,
} from './channels'

describe('notification channels', () => {
  test('a row says the kind, the events and the app', () => {
    expect(channelLine({ channel_type: 'slack', events: [] }, undefined)).toBe(
      'Slack · Every event',
    )
    expect(
      channelLine({ channel_type: 'email', events: ['failed'] }, 'Shop'),
    ).toBe('Email · Build failed · Shop')
    expect(eventsLine({ events: ['failed', 'succeeded'] })).toBe('2 events')
  })

  test('where a channel posts', () => {
    expect(target({ url_host: 'hooks.slack.com' })).toBe('hooks.slack.com')
    expect(
      target({
        smtp_summary: { recipients: ['a@x.dev', 'b@x.dev', 'c@x.dev'] },
      }),
    ).toBe('3 addresses')
    expect(target({})).toBe(undefined)
  })

  test('what a new channel needs', () => {
    const slack = newChannel('slack')
    expect(channelError(slack)).toBe('Name the channel')
    expect(channelError({ ...slack, name: 'Team' })).toBe('Add the URL')
    expect(
      channelError({ ...slack, name: 'Team', url: 'https://x', sends: 'some' }),
    ).toBe('Choose at least one event')
    const email = { ...newChannel('email'), name: 'Mail', host: 'smtp.x' }
    expect(channelError(email)).toBe('Add the from address')
    expect(
      channelError({ ...email, from: 'ci@x.dev', recipients: 'a@x.dev' }),
    ).toBe(undefined)
  })

  test('a new webhook sends its URL, secret and chosen events', () => {
    expect(
      createBody({
        ...newChannel('webhook'),
        name: ' Hook ',
        url: 'https://x.dev/hook',
        secret: 's3',
        sends: 'some',
        events: ['failed'],
        app: 'p1',
      }),
    ).toEqual({
      channel_type: 'webhook',
      name: 'Hook',
      events: ['failed'],
      project_id: 'p1',
      url: 'https://x.dev/hook',
      secret: 's3',
      slack_channel_id: undefined,
    })
  })

  test('an edit keeps what was not typed again', () => {
    const edit = editChannel({
      id: 'c1',
      channel_type: 'email',
      name: 'Mail',
      events: ['failed'],
      project_id: 'p1',
      smtp_summary: {
        host: 'smtp.x',
        port: 465,
        username: 'ci',
        tls_mode: 'tls',
        from_address: 'ci@x.dev',
        recipients: ['a@x.dev', 'b@x.dev'],
      },
    })
    expect(channelError(edit)).toBe(undefined)
    expect(updateBody({ ...edit, app: '', sends: 'all' })).toEqual({
      name: 'Mail',
      events: [],
      project_id: '',
      smtp_config: {
        host: 'smtp.x',
        port: 465,
        username: 'ci',
        password: undefined,
        tls_mode: 'tls',
        from_address: 'ci@x.dev',
        recipients: ['a@x.dev', 'b@x.dev'],
      },
    })
    const slack = editChannel({
      id: 'c2',
      channel_type: 'slack',
      name: 'Team',
      events: [],
    })
    expect(channelError(slack)).toBe(undefined)
    expect(updateBody(slack).url).toBe(undefined)
  })

  test('a delivery says when, and how many tries it took', () => {
    expect(deliveryLine({ created_at: 1000, attempt_count: 1 }, 8200)).toBe(
      '2h ago',
    )
    expect(deliveryLine({ created_at: 1000, attempt_count: 3 }, 8200)).toBe(
      '2h ago · 3 tries',
    )
  })
})
