// Kit: the search kind of Field. Typing asks for matches; picking one sets
// the value. It loads when a sheet first shows one.
import { useAsyncOptions } from '@ui-sdk/solid/async-options'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxStatus,
} from '@ui-sdk/solid/combobox'
import { For, untrack } from 'solid-js'
import type { SearchField } from './field'

const PAUSE_MS = 200

export default function SearchBox(props: { field: SearchField }) {
  const found = useAsyncOptions(
    async (text: string, { signal }) => {
      // The first search runs as the field is built, outside any tracking.
      const options = await untrack(() => props.field.find(text, signal))
      return options.map((option) => ({
        value: option.id,
        label: option.title,
      }))
    },
    { debounce: PAUSE_MS, immediate: true },
  )
  return (
    <Combobox
      items={found.items}
      filter={false}
      status={found.status}
      value={props.field.value || null}
      onValueChange={(next) =>
        props.field.onChange(next === null ? '' : String(next))
      }
      onQueryChange={(text, details) => found.setQuery(text, details)}
    >
      <ComboboxInput class="in w" placeholder={props.field.placeholder} />
      <ComboboxContent sideOffset={4}>
        <ComboboxStatus>
          {(state) =>
            state.status === 'error'
              ? 'Could not search'
              : state.loading
                ? 'Searching…'
                : null
          }
        </ComboboxStatus>
        <ComboboxEmpty>
          {(state) => (state.empty && !state.loading ? props.field.none : null)}
        </ComboboxEmpty>
        <ComboboxList>
          <For each={found.items} keyed={(item) => item.value}>
            {(item) => (
              <ComboboxItem value={item().value} label={item().label}>
                {item().label}
              </ComboboxItem>
            )}
          </For>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
