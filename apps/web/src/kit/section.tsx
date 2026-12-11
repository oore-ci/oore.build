// Kit: Section, Row and Empty. A section is a heading line over rows; there
// is no box around it.
import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'
import { ActButton, type Act } from './button'
import { State, type StateName } from './state'

export function Section(props: {
  title: string
  count?: number
  /** A value for the whole section, such as "Last run 1h ago". */
  aside?: string
  /** Where the full list lives, when this section shows only part of it. */
  all?: { title: string; href: string }
  /** Adds a row to the section, such as "Add person". */
  action?: Act
  children: JSX.Element
}) {
  return (
    <section class="sec">
      <div class="sech">
        <span>
          <b>{props.title}</b>
          <Show when={props.count !== undefined}>
            <span class="c">{props.count}</span>
          </Show>
        </span>
        <Show when={props.aside}>
          <span>{props.aside}</span>
        </Show>
        <Show when={props.all}>
          {(all) => <a href={all().href}>{all().title}</a>}
        </Show>
        <Show when={props.action}>
          {(action) => <ActButton act={action()} />}
        </Show>
      </div>
      {props.children}
    </section>
  )
}

export function Row(props: {
  state?: StateName
  title: JSX.Element
  meta?: JSX.Element
  href?: string
  /** For sentences to read: the text wraps, and the meta sits under it. */
  wrap?: boolean
  children?: JSX.Element
}) {
  const inner = () => (
    <>
      <State is={props.state ?? 'none'} />
      <div class="cell">
        <span class="t">{props.title}</span>
        <Show when={props.meta}>
          <span class="m">{props.meta}</span>
        </Show>
      </div>
      <div class="r">{props.children}</div>
    </>
  )
  return (
    <Show
      when={props.href}
      fallback={<div class={['row', { wrap: props.wrap }]}>{inner()}</div>}
    >
      <a class={['row', { wrap: props.wrap }]} href={props.href}>
        {inner()}
      </a>
    </Show>
  )
}

/** The one line a page or section shows when it has nothing to list. */
export function Empty(props: { title: string; action?: Act }) {
  return (
    <div class="empty">
      <span>{props.title}</span>
      <Show when={props.action}>
        {(action) => <ActButton act={action()} />}
      </Show>
    </div>
  )
}
