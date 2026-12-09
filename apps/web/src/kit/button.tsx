// Kit: Button. Ink for the one primary action, outline for the rest, quiet
// for tools inside a part. It is the UI SDK's Button, dressed with the kit's
// classes, for a press or for a link.
import { Button as Root } from '@ui-sdk/solid/button'
import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'

/** One action as data: a verb, and either a place to go or a thing to do. */
export interface Act {
  verb: string
  href?: string
  onAct?: () => void
  pending?: boolean
  /** It stops or undoes something, so it is not drawn as the way forward. */
  plain?: boolean
}

export function Button(props: {
  primary?: boolean
  quiet?: boolean
  href?: string
  pending?: boolean
  submit?: boolean
  onClick?: () => void
  children: JSX.Element
}) {
  const look = () => ['btn', { pri: props.primary, q: props.quiet }]
  return (
    <Show
      when={props.href}
      fallback={
        <Root
          type={props.submit ? 'submit' : 'button'}
          class={look()}
          // Busy keeps its place in the tab order and takes no press.
          disabled={props.pending}
          focusableWhenDisabled
          aria-busy={props.pending ? 'true' : undefined}
          onClick={() => props.onClick?.()}
        >
          {props.children}
        </Root>
      }
    >
      <Root class={look()} render={(link) => <a {...link} href={props.href} />}>
        {props.children}
      </Root>
    </Show>
  )
}

/** Renders an `Act`. Parts that take an action as data use this. */
export function ActButton(props: { act: Act; primary?: boolean }) {
  return (
    <Button
      primary={props.primary}
      href={props.act.href}
      pending={props.act.pending}
      onClick={() => props.act.onAct?.()}
    >
      {props.act.verb}
    </Button>
  )
}
