// Kit: Menu. Everything that is not the primary action lives behind one
// "more" button.
import {
  Menu as Root,
  MenuContent,
  MenuItem as Item,
  MenuTrigger,
} from '@ui-sdk/solid/menu'
import { For } from 'solid-js'

export interface MenuItem {
  title: string
  /** A returned promise keeps the menu open until it settles. */
  onAct: () => void | Promise<void>
}

export function Menu(props: { label?: string; items: Array<MenuItem> }) {
  const act = (title: string) =>
    props.items.find((item) => item.title === title)?.onAct()
  return (
    <Root onAction={(title) => act(String(title))}>
      <MenuTrigger class="btn q" aria-label={props.label ?? 'More actions'}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="3" cy="7" r="1.1" fill="currentColor" />
          <circle cx="7" cy="7" r="1.1" fill="currentColor" />
          <circle cx="11" cy="7" r="1.1" fill="currentColor" />
        </svg>
      </MenuTrigger>
      <MenuContent align="end" sideOffset={4}>
        <For each={props.items} keyed={(item) => item.title}>
          {(item) => <Item value={item().title}>{item().title}</Item>}
        </For>
      </MenuContent>
    </Root>
  )
}
