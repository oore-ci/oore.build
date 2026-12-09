// The dot on the Home link while anything needs someone. It asks the same
// questions Home does, so it loads after the first paint, on its own.
import { Show } from 'solid-js'
import { useNeeds } from '../data/use-needs'

export default function NeedsDot() {
  const needs = useNeeds()
  return (
    <Show when={needs().length > 0}>
      <span class="dot" role="img" aria-label="Needs you" />
    </Show>
  )
}
