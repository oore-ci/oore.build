// Reading a source that is allowed to fail.
interface Asked<Answer> {
  readonly isError: boolean
  readonly data: Answer | undefined
}

/**
 * What a source said, or nothing when it failed or was never asked. One
 * source failing must not hide what the others found.
 */
export function answer<Answer>(source: Asked<Answer>, asked = true) {
  return asked && !source.isError ? (source.data ?? undefined) : undefined
}
