// The clock, as a signal that moves while subscribers listen, so timers stop
// once no view or test observes them.
import { createSignal, getObserver } from 'solid-js'

const TICK_MS = 30_000
const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function clock(intervalMs: number): () => number {
  let timer: ReturnType<typeof setInterval> | undefined
  let at = Date.now()
  const [tick, setTick] = createSignal(0, {
    unobserved() {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    },
  })
  return () => {
    if (getObserver()) {
      if (timer === undefined) {
        at = Date.now()
        timer = setInterval(() => {
          at = Date.now()
          setTick((n) => n + 1)
        }, intervalMs)
      }
      tick()
      return at
    }
    return Date.now()
  }
}

const now = clock(TICK_MS)

/** Seconds since the epoch. Tracks the clock. */
export function nowSeconds(): number {
  return Math.floor(now() / 1000)
}

/** "now", "42s", "5m", "3h", "2d": how long `seconds` is, in one unit. */
export function span(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  if (total < 5) return 'now'
  if (total < MINUTE) return `${total}s`
  if (total < HOUR) return `${Math.floor(total / MINUTE)}m`
  if (total < DAY) return `${Math.floor(total / HOUR)}h`
  return `${Math.floor(total / DAY)}d`
}

/** "just now", "5m ago": how long ago something `seconds` back was. */
export function ago(seconds: number): string {
  const said = span(seconds)
  return said === 'now' ? 'just now' : `${said} ago`
}

/** How long ago `epochSeconds` was. Tracks the clock. */
export function since(epochSeconds: number): string {
  return span(nowSeconds() - epochSeconds)
}

const second = clock(1000)

/**
 * Seconds since the epoch, moving every second. For the one thing on a page
 * that counts up, such as a running build; lists use `nowSeconds`.
 */
export function thisSecond(): number {
  return Math.floor(second() / 1000)
}
