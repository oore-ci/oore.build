// Kit: the number kind of Field. Loaded on screens with numeric settings.
import { NumberInput, NumberInputControl } from '@ui-sdk/solid/number-input'
import { Show } from 'solid-js'
import type { NumberField } from './field'

export default function NumberBox(props: { field: NumberField }) {
  return (
    <>
      <NumberInput
        class="hold"
        min={0}
        format={{ useGrouping: false }}
        value={
          props.field.none && props.field.value === 0 ? null : props.field.value
        }
        onValueChange={(next) => props.field.onChange(next ?? 0)}
      >
        <NumberInputControl class="in num" placeholder={props.field.none} />
      </NumberInput>
      <Show when={props.field.unit}>
        <span>{props.field.unit}</span>
      </Show>
    </>
  )
}
