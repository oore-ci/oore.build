// The people of the demo dataset. Only a demo build loads this module.
import { DEMO_PERSONAS, getDemoSession } from 'web-src/demo/personas'
import { cache } from './cache'
import { startSession } from './session-edit'

export const demoPeople = DEMO_PERSONAS.map((person) => ({
  id: person.userId,
  name: person.displayName,
  role: person.role,
}))

/** Looks at the demo through one of its people's eyes. */
export function signInAsDemoPerson(id: string): void {
  const person = DEMO_PERSONAS.find(({ userId }) => userId === id)
  if (!person) return
  cache.clear()
  startSession(getDemoSession(person), 'local')
}
