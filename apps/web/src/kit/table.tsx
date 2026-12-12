// Kit: Table. Rows that share columns. The first column names the row and,
// when the row leads somewhere, is its link; the link covers the whole row.
import type { JSX } from '@solidjs/web'
import { createMemo, For, Loading, Show } from 'solid-js'
import { LazyMenu } from './lazy-menu'
import type { MenuItem } from './menu'
import { State, type StateName } from './state'

export interface Column<Item> {
  title: string
  cell: (item: Item) => JSX.Element
  /** Share of the free width. Defaults to 1. */
  grow?: number
  /** As wide as its content and aligned to the end: times, sizes, counts. */
  fit?: boolean
  /** Stays on a phone. The first column always does. */
  keep?: boolean
}

export function Table<Item>(props: {
  label: string
  columns: [Column<Item>, ...Array<Column<Item>>]
  items: Array<Item>
  id: (item: Item) => string
  state?: (item: Item) => StateName
  href?: (item: Item) => string | undefined
  menu?: (item: Item) => Array<MenuItem>
}) {
  const tracks = (phone: boolean) => {
    const columns = props.columns
      .filter((column, index) => !phone || index === 0 || column.keep)
      .map((column) =>
        column.fit ? 'auto' : `minmax(0, ${column.grow ?? 1}fr)`,
      )
    return [props.state ? '16px' : '', ...columns, props.menu ? '40px' : '']
      .filter(Boolean)
      .join(' ')
  }
  const style = createMemo(
    () => ({
      '--cols': tracks(false),
      '--cols-phone': tracks(true),
    }),
    {
      equals: (a, b) =>
        a['--cols'] === b['--cols'] && a['--cols-phone'] === b['--cols-phone'],
    },
  )
  const look = (column: Column<Item>, index: number) => [
    'cell',
    { end: column.fit, hs: index > 0 && !column.keep, m: index > 0 },
  ]

  return (
    <div class="tbl" role="table" aria-label={props.label} style={style()}>
      <div role="rowgroup">
        <div class="th" role="row">
          <Show when={props.state}>
            <span role="columnheader" aria-label="State" />
          </Show>
          <For each={props.columns} keyed={(column) => column.title}>
            {(column, index) => (
              <span class={look(column(), index())} role="columnheader">
                {column().title}
              </span>
            )}
          </For>
          <Show when={props.menu}>
            <span role="columnheader" aria-label="Actions" />
          </Show>
        </div>
      </div>
      <div role="rowgroup">
        <For each={props.items} keyed={(item) => props.id(item)}>
          {(item) => (
            <div role="row">
              <Show when={props.state}>
                {(state) => (
                  <span role="cell">
                    <State is={state()(item())} />
                  </span>
                )}
              </Show>
              <For each={props.columns} keyed={(column) => column.title}>
                {(column, index) => (
                  <span class={look(column(), index())} role="cell">
                    <Show when={index() === 0} fallback={column().cell(item())}>
                      <Show
                        when={props.href?.(item())}
                        fallback={
                          <span class="t">{column().cell(item())}</span>
                        }
                      >
                        {(href) => (
                          <a class="t" href={href()}>
                            {column().cell(item())}
                          </a>
                        )}
                      </Show>
                    </Show>
                  </span>
                )}
              </For>
              <Show when={props.menu}>
                {(menu) => (
                  <span class="act" role="cell">
                    <Loading>
                      <LazyMenu items={menu()(item())} />
                    </Loading>
                  </span>
                )}
              </Show>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
