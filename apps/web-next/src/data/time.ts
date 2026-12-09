// The clock, as a signal that moves twice a minute, so "5m ago" keeps up
// without every row owning a timer.
import { createSignal } from 'solid-js'

const TICK_MS = 30_000
const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const [now, setNow] = createSignal(Date.now())
setInterval(() => setNow(Date.now()), TICK_MS)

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

/** How long ago `epochSeconds` was. Tracks the clock. */
export function since(epochSeconds: number): string {
  return span(nowSeconds() - epochSeconds)
}
