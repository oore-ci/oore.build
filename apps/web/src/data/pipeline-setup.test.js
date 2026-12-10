import { describe, expect, test } from 'bun:test'
import {
  androidSigningLine,
  appStoreLine,
  iosSigningLine,
  playLine,
  workflowLine,
} from './pipeline-setup'

const NOW = 1_800_000_000
const DAY = 86_400

const ios = (over) => ({
  enabled: true,
  export_method: 'app_store',
  mode: 'manual',
  identity_name: 'Acme Distribution',
  bundle_ids: [],
  provisioning_profiles: [],
  ...over,
})

describe('pipeline setup lines', () => {
  test('a part that is off has no line', () => {
    expect(iosSigningLine(ios({ enabled: false }), NOW)).toBeUndefined()
    expect(
      androidSigningLine({ release: { enabled: false }, debug: {} }),
    ).toBeUndefined()
    expect(
      appStoreLine({ config: { enabled: false, testflight_groups: [] } }),
    ).toBeUndefined()
    expect(playLine({ config: null })).toBeUndefined()
  })

  test('iOS signing names the identity and warns before it expires', () => {
    expect(iosSigningLine(ios({}), NOW)).toEqual({
      text: 'Acme Distribution · App Store',
    })
    expect(iosSigningLine(ios({ p12_expires_at: NOW + 3 * DAY }), NOW)).toEqual(
      {
        text: 'Acme Distribution · App Store · certificate expires in 3 days',
        bad: true,
      },
    )
    expect(iosSigningLine(ios({ p12_expires_at: NOW - DAY }), NOW)).toEqual({
      text: 'Acme Distribution · App Store · certificate expired',
      bad: true,
    })
  })

  test('Android signing without a keystore is broken', () => {
    expect(
      androidSigningLine({
        release: { enabled: true, has_keystore: false },
        debug: {},
      }),
    ).toEqual({ text: 'No keystore', bad: true })
    expect(
      androidSigningLine({
        release: {
          enabled: true,
          has_keystore: true,
          keystore_filename: 'upload.jks',
          key_alias: 'upload',
        },
        debug: {},
      }),
    ).toEqual({ text: 'upload.jks · alias upload' })
    expect(
      androidSigningLine({
        release: {
          enabled: true,
          has_keystore: false,
          identity_id: 'sid-1',
          identity_name: 'Shop release',
        },
        debug: {},
      }),
    ).toEqual({ text: 'Shop release' })
  })

  test('publishing says where a build goes', () => {
    expect(
      appStoreLine({
        has_api_key: true,
        config: { enabled: true, testflight_groups: ['Internal', 'QA'] },
      }),
    ).toEqual({ text: 'TestFlight · Internal, QA' })
    expect(
      playLine({
        service_account_secret_present: true,
        config: { track: 'production', rollout_percent: 20 },
      }),
    ).toEqual({ text: 'production track · 20% of users' })
    expect(
      playLine({
        service_account_secret_present: false,
        config: { track: 'internal' },
      }),
    ).toEqual({ text: 'No Google Play key', bad: true })
  })

  test('a workflow says what it builds and where it sends it', () => {
    expect(
      workflowLine({
        name: 'release',
        platforms: ['android', 'ios'],
        triggers: [],
        uses_pipeline_triggers: false,
        publishes: [
          'android publishes to the Google Play internal track (workflows.release.targets.android.publish.play)',
          'ios publishes to the TestFlight group Internal (workflows.release.targets.ios.publish.testflight)',
        ],
      }),
    ).toEqual({
      text: 'Android, iOS · Google Play internal track, TestFlight group Internal',
    })
    expect(
      workflowLine({
        name: 'broken',
        platforms: [],
        triggers: [],
        uses_pipeline_triggers: true,
        publishes: [],
        errors: ['steps must not be empty'],
      }),
    ).toEqual({ text: 'steps must not be empty', bad: true })
  })
})
