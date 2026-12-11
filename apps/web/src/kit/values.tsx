// Kit: values. What may sit inside a row or a cell besides plain text.
import type { JSX } from '@solidjs/web'
import { createEffect, createSignal, Show } from 'solid-js'
import { Button } from './button'
import { useOverlays } from './overlays'

/** Text for something that failed. The only red text a screen can write. */
export function Bad(props: { children: JSX.Element }) {
  return <span class="bad">{props.children}</span>
}

/** Identifiers, paths, hashes and versions. */
export function Mono(props: { children: JSX.Element }) {
  return <span class="mono">{props.children}</span>
}

/** A value people paste elsewhere: shown in mono with a copy button. */
export function Copy(props: { value: string; label: string }) {
  const overlays = useOverlays()
  const copy = () => {
    void navigator.clipboard.writeText(props.value).then(
      () => overlays.notify(`${props.label} copied`),
      () => overlays.notify(`Could not copy ${props.label.toLowerCase()}`),
    )
  }
  return (
    <span class="copy">
      <span class="mono">{props.value}</span>
      <Button quiet onClick={copy}>
        Copy
      </Button>
    </span>
  )
}

interface Drawn {
  size: number
  path: string
}

/** The dark squares of a code as one path, one unit a square. */
async function draw(value: string): Promise<Drawn> {
  // Only pages that show a code pay for drawing one.
  const { encode } = await import('uqr')
  const { data, size } = encode(value, { border: 2, ecc: 'M' })
  const path = data
    .flatMap((row, y) =>
      row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])),
    )
    .join('')
  return { size, path }
}

/**
 * A code a phone's camera opens. Dark on white whatever the theme, which
 * is what cameras read best.
 */
export function Qr(props: { value: string; label: string }) {
  const [drawn, setDrawn] = createSignal<Drawn>()
  createEffect(
    () => props.value,
    (value) => {
      let cancelled = false
      const update = async () => {
        const next = await draw(value)
        if (!cancelled) setDrawn(next)
      }
      void update()
      return () => {
        cancelled = true
      }
    },
  )
  return (
    <Show when={drawn()}>
      {(code) => (
        <svg
          class="qr"
          role="img"
          aria-label={props.label}
          viewBox={`0 0 ${code().size} ${code().size}`}
        >
          <path d={code().path} />
        </svg>
      )}
    </Show>
  )
}
