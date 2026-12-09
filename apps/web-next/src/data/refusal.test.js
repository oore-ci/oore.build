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

test('the sentence is read from the error the client throws', async () => {
  const { refusalCode } = await import('./refusal')
  const thrown = new Error('Track is not valid', {
    cause: { error: 'Track is not valid', code: 'invalid_input' },
  })
  expect(refusal(thrown, 'No')).toBe('Track is not valid')
  expect(refusalCode(thrown)).toBe('invalid_input')
  expect(refusal(new Error('Bad Gateway', { cause: '' }), 'No')).toBe('No')
  expect(refusalCode(new TypeError('Failed to fetch'))).toBeUndefined()
})
