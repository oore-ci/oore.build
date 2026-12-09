// Kit: values. What may sit inside a row or a cell besides plain text.
import type { JSX } from '@solidjs/web'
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
