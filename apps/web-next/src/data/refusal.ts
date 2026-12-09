// Why the daemon refused something, in its own words when it gave any.
import * as v from 'valibot'

const body = v.object({
  error: v.pipe(v.string(), v.minLength(1)),
  code: v.optional(v.string()),
})

// The client throws an error that keeps the daemon's answer as its cause.
const refused = v.union([
  body,
  v.pipe(
    v.object({ cause: body }),
    v.transform(({ cause }) => cause),
  ),
])

/**
 * The daemon answers a refused request with `{ error, code }`. Its sentence
 * says what to fix, so it is shown as it is; anything else gets `otherwise`.
 */
export function refusal(cause: unknown, otherwise: string): string {
  const parsed = v.safeParse(refused, cause)
  return parsed.success ? parsed.output.error : otherwise
}

/** The daemon's code for a refusal, for the few that get their own words. */
export function refusalCode(cause: unknown): string | undefined {
  const parsed = v.safeParse(refused, cause)
  return parsed.success ? parsed.output.code : undefined
}
