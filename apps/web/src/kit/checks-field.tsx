// Kit: the checks kind of Field. Loaded on screens with multi-select checkboxes.
import {
  Checkbox,
  CheckboxGroup,
  CheckboxIndicator,
} from '@ui-sdk/solid/checkbox'
import { Label } from '@ui-sdk/solid/label'
import { For } from 'solid-js'
import type { ChecksField } from './field'

export default function ChecksBox(props: { field: ChecksField }) {
  return (
    <CheckboxGroup
      class="hold"
      aria-label={props.field.label}
      value={props.field.value}
      onValueChange={(next) => props.field.onChange(next)}
    >
      <For each={props.field.options} keyed={(option) => option.id}>
        {(option) => (
          <Label class="ck">
            <Checkbox value={option().id}>
              <CheckboxIndicator>
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 14 14"
                  aria-hidden="true"
                >
                  <path
                    d="M3 7.4l2.6 2.6L11 4.6"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </CheckboxIndicator>
            </Checkbox>
            {option().title}
          </Label>
        )}
      </For>
    </CheckboxGroup>
  )
}
