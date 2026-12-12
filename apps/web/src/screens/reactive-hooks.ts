// Pure Solid 2.0 screen hooks with no UI kit (.tsx) dependencies so unit
// tests can import and verify them directly under Bun's browser condition.
import { useSearchParams } from '@solidjs/router'
import { createSignal, onFlush } from 'solid-js'
import { refusal } from '../data/refusal'

export interface SheetResettable {
  reset: () => void
}

export interface SheetMutationState {
  isError: boolean
  error: Error | null
}

/** Keeps an active tab synchronized with a URL search parameter. */
export function useTabParam<TabId extends string>(
  valid: ReadonlyArray<TabId>,
  fallback: TabId,
  key = 'tab',
  aliases?: ReadonlyArray<readonly [string, TabId]>,
): [() => TabId, (next: string) => void] {
  const [search, setSearch] = useSearchParams()
  const current = (): TabId => {
    const raw = search[key]
    const wanted = Array.isArray(raw) ? raw[0] : raw
    if (wanted && aliases) {
      const aliased = aliases.find(([from]) => from === wanted)?.[1]
      if (aliased) return aliased
    }
    return valid.find((id) => id === wanted) ?? fallback
  }
  const pick = (next: string) => {
    const chosen = valid.find((id) => id === next)
    if (!chosen) return
    onFlush(() =>
      setSearch({ [key]: chosen === fallback ? undefined : chosen }),
    )
  }
  return [current, pick]
}

/**
 * Manages a Sheet's local draft, client validation error and mutation error
 * resets across opens, and releases closing writes on flush before navigating.
 */
export function useSheetDraft<Draft>(
  ...mutations: ReadonlyArray<SheetResettable>
) {
  const [draft, setDraft] = createSignal<Draft>()
  const [missing, setMissing] = createSignal<string>()

  const isOpen = () => draft() !== undefined
  const open = (initial: Draft) => {
    for (const mutation of mutations) mutation.reset()
    setMissing(undefined)
    setDraft(() => initial)
  }
  const patch = (next: Partial<Draft>) => {
    setMissing(undefined)
    setDraft((now) => (now ? { ...now, ...next } : now))
  }
  const field = <Key extends keyof Draft>(key: Key) => {
    return (value: Draft[Key]) => {
      setMissing(undefined)
      setDraft((now) => (now ? { ...now, [key]: value } : now))
    }
  }
  const close = () => {
    setMissing(undefined)
    setDraft(undefined)
  }
  const closeAnd = (after: () => void) => {
    onFlush(close)
    after()
  }
  const submit = async <Result>(
    send: () => Promise<Result>,
    after?: (result: Result) => void,
  ): Promise<boolean> => {
    try {
      const result = await send()
      close()
      after?.(result)
      return true
    } catch {
      // The sheet stays open and displays the mutation's refusal.
      return false
    }
  }
  const error = (
    asked?: SheetMutationState,
    fallback = 'Could not save',
  ): string | undefined =>
    missing() ?? (asked?.isError ? refusal(asked.error, fallback) : undefined)

  return {
    draft,
    isOpen,
    open,
    patch,
    field,
    missing,
    setMissing,
    close,
    closeAnd,
    submit,
    error,
  }
}

/**
 * Holds unsaved edits layered over a reactive baseline using updater writes so
 * multiple updates in one frame never drop earlier fields.
 */
export function useUnsavedDraft<Draft extends object>(before: () => Draft) {
  const [typed, setTyped] = createSignal<Draft>()
  const now = () => typed() ?? before()
  const set = <Key extends keyof Draft>(key: Key) => {
    return (value: Draft[Key]) =>
      setTyped((current) => ({ ...(current ?? before()), [key]: value }))
  }
  const discard = () => setTyped(undefined)
  return { now, set, discard }
}

/** Tracks loaded page count for incrementally expanded lists. */
export function usePagedList(resetKey?: () => string) {
  const [pages, setPages] = createSignal(() => {
    resetKey?.()
    return 1
  })
  const more = () => setPages((count) => count + 1)
  return { pages, more }
}
