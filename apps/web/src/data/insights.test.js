import { describe, expect, test } from 'bun:test'
import {
  busiest,
  failingLine,
  healthFacts,
  overLimit,
  slowerLine,
  vitalsLine,
  vitalsTrouble,
} from './insights'

const totals = (finished, rate) => ({ finished, success_rate: rate })
const insights = (over) => ({
  totals: totals(124, 0.914),
  previous_totals: totals(98, 0.88),
  duration: { p50_seconds: 420, p90_seconds: 900, samples: 124 },
  previous_duration: { p50_seconds: 480, p90_seconds: 900, samples: 98 },
  queue_wait: { p50_seconds: 35, samples: 124 },
  ...over,
})

describe('insights in words', () => {
  test('the period beside the one before it', () => {
    expect(healthFacts(insights({}))).toEqual([
      { label: 'Builds', value: '124, was 98' },
      { label: 'Passed', value: '91%, was 88%' },
      { label: 'Typical build', value: '7m 00s, was 8m 00s' },
      { label: 'Typical wait', value: '35s' },
    ])
  })

  test('a number nothing was measured for is left out', () => {
    const quiet = insights({
      totals: totals(0, null),
      previous_totals: totals(0, null),
      duration: { samples: 0 },
      previous_duration: { samples: 0 },
      queue_wait: { samples: 0 },
    })
    expect(healthFacts(quiet)).toEqual([{ label: 'Builds', value: '0' }])
  })

  test('apps, failing pipelines and slower steps', () => {
    expect(
      busiest([
        { project_id: 'a', totals: totals(3) },
        { project_id: 'b', totals: totals(9) },
      ]).map((app) => app.project_id),
    ).toEqual(['b', 'a'])
    expect(failingLine({ failures: 4, finished: 12, current_streak: 3 })).toBe(
      '4 of 12 failed · 3 in a row',
    )
    expect(failingLine({ failures: 1, finished: 12, current_streak: 0 })).toBe(
      '1 of 12 failed',
    )
    expect(slowerLine({ after_seconds: 130, before_seconds: 90 })).toBe(
      '2m 10s, was 1m 30s',
    )
  })

  test('what the stores measure', () => {
    const crash = { kind: 'crash_rate', unit: 'ratio', value: 0.0142 }
    const app = {
      store: 'google_play',
      vitals: [
        { ...crash, threshold: 0.0109 },
        { kind: 'launch_time', unit: 'ms', value: 640 },
        { kind: 'hang_rate', unit: 's/hr', value: null },
      ],
    }
    expect(vitalsLine(app)).toBe('Crashes 1.42% · Launch 640 ms')
    expect(overLimit(app.vitals[0])).toBe(true)
    expect(overLimit(crash)).toBe(false)
    expect(vitalsTrouble(app)).toBe('Crashes over the limit')
    expect(vitalsTrouble({ vitals: [], error: 'Play refused the key' })).toBe(
      'Play refused the key',
    )
    expect(vitalsTrouble({ vitals: [crash] })).toBeUndefined()
    expect(vitalsLine({ vitals: [] })).toBeUndefined()
  })
})
