// Kit: Button. Ink for the one primary action, outline for the rest, quiet
// for tools inside a part.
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
  pressed?: boolean
  pending?: boolean
  submit?: boolean
  onClick?: () => void
  children: JSX.Element
}) {
  const look = () => ['btn', { pri: props.primary, q: props.quiet }]
  const pressed = () => {
    if (props.pressed === undefined) return undefined
    return props.pressed ? 'true' : 'false'
  }
  return (
    <Show
      when={props.href}
      fallback={
        <button
          type={props.submit ? 'submit' : 'button'}
          class={look()}
          aria-pressed={pressed()}
          aria-busy={props.pending ? 'true' : undefined}
          data-pressed={props.pressed ? '' : undefined}
          data-pending={props.pending ? '' : undefined}
          disabled={props.pending}
          onClick={() => props.onClick?.()}
        >
          {props.children}
        </button>
      }
    >
      <a class={look()} href={props.href}>
        {props.children}
      </a>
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
