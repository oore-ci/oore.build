// Kit: Tabs. At most four, one level deep. The tab line carries only words
// and a count.
import { Tabs as Root, TabsList, TabsPanel, TabsTab } from '@ui-sdk/solid/tabs'
import type { JSX } from '@solidjs/web'
import { createSignal, For, Loading, Show, untrack } from 'solid-js'

export interface Tab {
  id: string
  title: string
  count?: number
  body: () => JSX.Element
}

const MOST = 4

export function Tabs(props: {
  label: string
  tabs: [Tab, Tab, ...Array<Tab>]
  /** The open tab, when the page keeps it in the address. */
  value?: string
  onChange?: (id: string) => void
}) {
  const shown = () => props.tabs.slice(0, MOST)
  const [active, setActive] = createSignal(() => props.value)
  return (
    <Root
      defaultValue={props.value === undefined ? props.tabs[0].id : undefined}
      value={active()}
      onValueChange={(next) => {
        if (next === null) return
        const id = String(next)
        if (props.value !== undefined) setActive(id)
        props.onChange?.(id)
      }}
    >
      <TabsList aria-label={props.label}>
        <For each={shown()} keyed={(tab) => tab.id}>
          {(tab) => (
            <TabsTab value={tab().id}>
              {tab().title}
              <Show when={tab().count !== undefined}> {tab().count}</Show>
            </TabsTab>
          )}
        </For>
      </TabsList>
      <For each={shown()} keyed={(tab) => tab.id}>
        {(tab) => (
          <TabsPanel value={tab().id}>
            {/* The tab opens at once and its rows follow. A page may hand
                over a fresh list of tabs; the body it first gave stays. */}
            <Loading fallback={<div class="skeleton" aria-busy="true" />}>
              {untrack(() => tab().body)()}
            </Loading>
          </TabsPanel>
        )}
      </For>
    </Root>
  )
}
