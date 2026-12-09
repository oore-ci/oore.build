import { describe, expect, test } from 'bun:test'
import {
  answered,
  approvalState,
  asker,
  decided,
  ran,
  sends,
  settled,
} from './approvals'

const NOW = 1_800_000_000
const request = (over) => ({
  status: 'pending',
  token_name: 'Release automation',
  project_name: 'FlutterShop',
  created_at: NOW - 360,
  expires_at: NOW + 7200,
  ...over,
})

describe('a call that waits for a person', () => {
  test('how a list draws it', () => {
    expect(approvalState(request({}))).toBe('need')
    expect(approvalState(request({ status: 'denied' }))).toBe('skip')
    expect(approvalState(request({ status: 'expired' }))).toBe('skip')
    expect(
      approvalState(request({ status: 'approved', result: { status: 200 } })),
    ).toBe('ok')
    expect(
      approvalState(request({ status: 'approved', result: { status: 409 } })),
    ).toBe('bad')
    expect(ran({ result: { status: 204 } })).toBe(true)
    expect(ran({ result: null })).toBe(false)
  })

  test('who asks and what became of it', () => {
    expect(asker(request({}))).toBe('Release automation · FlutterShop')
    expect(asker(request({ project_name: null }))).toBe('Release automation')
    expect(settled(request({}), NOW)).toBe('Expires in 2h')
    expect(
      decided(
        request({
          status: 'denied',
          decided_at: NOW - 7200,
          decided_by_email: 'dana@example.com',
        }),
        NOW,
      ),
    ).toBe('Denied by dana@example.com 2h ago')
    expect(
      decided(request({ status: 'expired', expires_at: NOW - 86_400 }), NOW),
    ).toBe('Expired 1d ago')
  })

  test('what it sends and what it answered, a line each', () => {
    expect(sends({ request_body: { fraction: 0.5 } })).toEqual([
      { n: 1, text: '{' },
      { n: 2, text: '  "fraction": 0.5' },
      { n: 3, text: '}' },
    ])
    expect(sends({ request_body: null })).toEqual([])
    expect(answered({ result: { status: 200, body: true } })).toEqual([
      { n: 1, text: 'true' },
    ])
    expect(answered({ result: null })).toEqual([])
  })
})
