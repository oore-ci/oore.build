// Why the daemon refused something, in its own words when it gave any.
import * as v from 'valibot'

const refused = v.object({ error: v.pipe(v.string(), v.minLength(1)) })

/**
 * The daemon answers a refused request with `{ error, code }`. Its sentence
 * says what to fix, so it is shown as it is; anything else gets `otherwise`.
 */
export function refusal(cause: unknown, otherwise: string): string {
  const parsed = v.safeParse(refused, cause)
  return parsed.success ? parsed.output.error : otherwise
}
