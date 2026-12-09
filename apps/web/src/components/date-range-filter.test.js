import { expect, test } from 'bun:test'
import { validSearchDate } from '@/components/date-range-filter'

test('validSearchDate accepts real calendar days and rejects rollover dates', () => {
  expect(validSearchDate('2026-02-28')).toBe('2026-02-28')
  expect(validSearchDate('2024-02-29')).toBe('2024-02-29')
  expect(validSearchDate('2025-02-29')).toBeUndefined()
  expect(validSearchDate('2026-02-31')).toBeUndefined()
  expect(validSearchDate('2026-04-31')).toBeUndefined()
  expect(validSearchDate('not-a-date')).toBeUndefined()
})
