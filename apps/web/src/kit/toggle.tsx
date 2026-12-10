// Kit: Toggle. A quiet tool that stays on, like wrapping the lines of a log.
// It is the UI SDK's Toggle with the quiet button's look.
import { Toggle as Root } from '@ui-sdk/solid/toggle'
import type { JSX } from '@solidjs/web'

export function Toggle(props: {
  pressed: boolean
  onChange: (pressed: boolean) => void
  children: JSX.Element
}) {
  return (
    <Root
      class="btn q"
      pressed={props.pressed}
      onPressedChange={(next) => props.onChange(next)}
    >
      {props.children}
    </Root>
  )
}
