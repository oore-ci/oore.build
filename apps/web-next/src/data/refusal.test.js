import { expect, test } from 'bun:test'
import { refusal } from './refusal'

test('the daemon’s own sentence is shown, anything else falls back', () => {
  expect(
    refusal({ error: 'Track is not valid', code: 'invalid_input' }, 'No'),
  ).toBe('Track is not valid')
  expect(refusal(new TypeError('Failed to fetch'), 'Could not save')).toBe(
    'Could not save',
  )
  expect(refusal({ error: '' }, 'Could not save')).toBe('Could not save')
  expect(refusal(undefined, 'Could not save')).toBe('Could not save')
})
