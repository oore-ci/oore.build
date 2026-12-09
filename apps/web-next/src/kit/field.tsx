// Kit: Field. One labelled setting on one row. The label is the only text a
// field has; an error line appears when the daemon rejects the value.
import { Checkbox, CheckboxIndicator } from '@ui-sdk/solid/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/solid/select'
import { Switch, SwitchThumb } from '@ui-sdk/solid/switch'
import type { JSX } from '@solidjs/web'
import { For, lazy, Loading, Show } from 'solid-js'

export interface Option {
  id: string
  title: string
}

interface Common {
  label: string
  error?: string
}

interface TextField extends Common {
  kind: 'text' | 'code'
  value: string
  placeholder?: string
  onChange: (value: string) => void
}

interface SecretField extends Common {
  kind: 'secret'
  value: string
  /** A value is already stored; it is never sent back to the browser. */
  stored?: boolean
  onChange: (value: string) => void
}

interface NumberField extends Common {
  kind: 'number'
  value: number
  unit?: string
  /** What the box says at 0 when 0 means unset, such as "No limit". */
  none?: string
  onChange: (value: number) => void
}

interface SelectField extends Common {
  kind: 'select'
  value: string
  options: Array<Option>
  onChange: (value: string) => void
}

interface ToggleField extends Common {
  kind: 'toggle'
  value: boolean
  onChange: (value: boolean) => void
}

interface ChecksField extends Common {
  kind: 'checks'
  value: Array<string>
  options: Array<Option>
  onChange: (value: Array<string>) => void
}

export interface SearchField extends Common {
  kind: 'search'
  /** The id of the option picked, or '' before one is. */
  value: string
  placeholder?: string
  /** What the list says when nothing matches, such as "No repositories". */
  none: string
  /** The options that match what was typed. */
  find: (text: string) => Promise<Array<Option>>
  onChange: (value: string) => void
}

interface FileField extends Common {
  kind: 'file'
  value: Array<File>
  /** The endings a file may have, such as ".p12". */
  accept: string
  /** More than one file may be picked. */
  many?: boolean
  onChange: (files: Array<File>) => void
}

export type FieldProps =
  | FileField
  | SearchField
  | TextField
  | SecretField
  | NumberField
  | SelectField
  | ToggleField
  | ChecksField

const SearchBox = lazy(() => import('./search-field'))

const invalid = (field: Common) => (field.error ? 'true' : undefined)

function TextBox(props: { field: TextField }) {
  return (
    <input
      class={['in w', { mono: props.field.kind === 'code' }]}
      aria-label={props.field.label}
      aria-invalid={invalid(props.field)}
      spellcheck={props.field.kind === 'code' ? 'false' : undefined}
      placeholder={props.field.placeholder}
      value={props.field.value}
      onInput={(event) => props.field.onChange(event.currentTarget.value)}
    />
  )
}

function FileBox(props: { field: FileField }) {
  const picked = () => props.field.value.map((file) => file.name).join(', ')
  return (
    <label class={['in w file', { mono: picked() !== '' }]}>
      <input
        type="file"
        class="vh"
        aria-label={props.field.label}
        aria-invalid={invalid(props.field)}
        accept={props.field.accept}
        multiple={props.field.many}
        onChange={(event) =>
          props.field.onChange([...(event.currentTarget.files ?? [])])
        }
      />
      {picked() || (props.field.many ? 'Choose files' : 'Choose a file')}
    </label>
  )
}

function SecretBox(props: { field: SecretField }) {
  return (
    <input
      class="in w mono"
      type="password"
      autocomplete="off"
      aria-label={props.field.label}
      aria-invalid={invalid(props.field)}
      placeholder={props.field.stored ? '••••••••' : undefined}
      value={props.field.value}
      onInput={(event) => props.field.onChange(event.currentTarget.value)}
    />
  )
}

function NumberBox(props: { field: NumberField }) {
  const label = () =>
    props.field.unit
      ? `${props.field.label}, ${props.field.unit}`
      : props.field.label
  return (
    <>
      <input
        class="in num"
        inputmode="numeric"
        aria-label={label()}
        aria-invalid={invalid(props.field)}
        placeholder={props.field.none}
        value={
          props.field.none && props.field.value === 0 ? '' : props.field.value
        }
        onInput={(event) =>
          props.field.onChange(Number(event.currentTarget.value) || 0)
        }
      />
      <Show when={props.field.unit}>
        <span>{props.field.unit}</span>
      </Show>
    </>
  )
}

function Chevron() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path
        d="M2.5 4l2.5 2.5L7.5 4"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )
}

function Pick(props: { field: SelectField }) {
  const items = () =>
    props.field.options.map((option) => ({
      value: option.id,
      label: option.title,
    }))
  return (
    <Select
      items={items()}
      value={props.field.value}
      onValueChange={(next) => {
        // An option's id may be '', which stands for "none".
        if (next !== null) props.field.onChange(String(next))
      }}
    >
      <SelectTrigger
        class="in w sel"
        aria-label={props.field.label}
        aria-invalid={invalid(props.field)}
      >
        <SelectValue />
        <Chevron />
      </SelectTrigger>
      <SelectContent sideOffset={4}>
        <For each={props.field.options} keyed={(option) => option.id}>
          {(option) => (
            <SelectItem value={option().id}>{option().title}</SelectItem>
          )}
        </For>
      </SelectContent>
    </Select>
  )
}

function Toggle(props: { field: ToggleField }) {
  return (
    <Switch
      aria-label={props.field.label}
      checked={props.field.value}
      onCheckedChange={(next) => props.field.onChange(next)}
    >
      <SwitchThumb />
    </Switch>
  )
}

function Checks(props: { field: ChecksField }) {
  const set = (id: string, on: boolean) =>
    props.field.onChange(
      props.field.options
        .map((option) => option.id)
        .filter((other) =>
          other === id ? on : props.field.value.includes(other),
        ),
    )
  return (
    <For each={props.field.options} keyed={(option) => option.id}>
      {(option) => (
        <label class="ck">
          <Checkbox
            checked={props.field.value.includes(option().id)}
            onCheckedChange={(next) => set(option().id, next === true)}
          >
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
        </label>
      )}
    </For>
  )
}

function control(field: FieldProps): JSX.Element {
  switch (field.kind) {
    case 'text':
    case 'code':
      return <TextBox field={field} />
    case 'secret':
      return <SecretBox field={field} />
    case 'number':
      return <NumberBox field={field} />
    case 'select':
      return <Pick field={field} />
    case 'file':
      return <FileBox field={field} />
    case 'search':
      return (
        <Loading fallback={<input class="in w" disabled />}>
          <SearchBox field={field} />
        </Loading>
      )
    case 'toggle':
      return <Toggle field={field} />
    case 'checks':
      return <Checks field={field} />
  }
}

/** Checks wrap beside their label; a long list stacks under it and scrolls. */
const LONG = 6

function rowClass(field: FieldProps): string {
  if (field.kind !== 'checks') return 'row set'
  return field.options.length > LONG ? 'row set cks long' : 'row set cks'
}

export function Field(props: FieldProps) {
  return (
    <div class={rowClass(props)}>
      <div class="cell">{props.label}</div>
      <div class="r">{control(props)}</div>
      <Show when={props.error}>
        <div class="err bad" role="alert">
          {props.error}
        </div>
      </Show>
    </div>
  )
}
