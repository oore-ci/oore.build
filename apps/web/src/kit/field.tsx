// Kit: Field. One labelled setting on one row. The label is the only text a
// field has; an error line appears when the daemon rejects the value. Every
// control is the UI SDK's, and the SDK's Field ties it to its label and error.
import { Checkbox, CheckboxIndicator } from '@ui-sdk/solid/checkbox'
import {
  Field as Root,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@ui-sdk/solid/field'
import { FileInput, FileInputTrigger } from '@ui-sdk/solid/file-input'
import { Input } from '@ui-sdk/solid/input'
import { Label } from '@ui-sdk/solid/label'
import { NumberInput, NumberInputControl } from '@ui-sdk/solid/number-input'
import {
  PasswordInput,
  PasswordInputControl,
} from '@ui-sdk/solid/password-input'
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

function TextBox(props: { field: TextField }) {
  return (
    <Input
      class={['in w', { mono: props.field.kind === 'code' }]}
      spellcheck={props.field.kind === 'code' ? 'false' : undefined}
      placeholder={props.field.placeholder}
      value={props.field.value}
      onValueChange={(next) => props.field.onChange(next)}
    />
  )
}

function FileBox(props: { field: FileField }) {
  const picked = () => props.field.value.map((file) => file.name).join(', ')
  return (
    <FileInput
      class="hold"
      accept={props.field.accept}
      multiple={props.field.many}
      value={props.field.value}
      onValueChange={(files) => props.field.onChange(files)}
    >
      <FileInputTrigger class={['in w file', { mono: picked() !== '' }]}>
        {picked() || (props.field.many ? 'Choose files' : 'Choose a file')}
      </FileInputTrigger>
    </FileInput>
  )
}

function SecretBox(props: { field: SecretField }) {
  return (
    <PasswordInput
      class="hold"
      autoComplete="off"
      value={props.field.value}
      onValueChange={(next) => props.field.onChange(next)}
    >
      <PasswordInputControl
        class="in w mono"
        placeholder={props.field.stored ? '••••••••' : undefined}
      />
    </PasswordInput>
  )
}

function NumberBox(props: { field: NumberField }) {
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
      <SelectTrigger class="in w sel">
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

function Flip(props: { field: ToggleField }) {
  return (
    <Switch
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
        <Label class="ck">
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
        </Label>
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
        <Loading fallback={<Input class="in w" disabled />}>
          <SearchBox field={field} />
        </Loading>
      )
    case 'toggle':
      return <Flip field={field} />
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

function Problem(props: { error?: string }) {
  return (
    <Show when={props.error}>
      <FieldError class="err bad" match>
        {props.error}
      </FieldError>
    </Show>
  )
}

export function Field(props: FieldProps) {
  return (
    <Show
      when={props.kind !== 'checks'}
      fallback={
        // Many boxes under one name are a set, not one field.
        <FieldSet
          class={rowClass(props)}
          render={(set) => <div {...set} role="group" />}
        >
          <FieldLegend class="cell" render={(legend) => <div {...legend} />}>
            {props.label}
          </FieldLegend>
          <div class="r">{control(props)}</div>
          <Problem error={props.error} />
        </FieldSet>
      }
    >
      <Root class={rowClass(props)} invalid={props.error ? true : undefined}>
        <FieldLabel class="cell">{props.label}</FieldLabel>
        <div class="r">{control(props)}</div>
        <Problem error={props.error} />
      </Root>
    </Show>
  )
}
