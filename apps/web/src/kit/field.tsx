// Kit: Field. One labelled setting on one row. The label is the only text a
// field has; an error line appears when the daemon rejects the value. Every
// control is the UI SDK's, and the SDK's Field ties it to its label and error.
import {
  Field as Root,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@ui-sdk/solid/field'
import { Input } from '@ui-sdk/solid/input'
import {
  PasswordInput,
  PasswordInputControl,
} from '@ui-sdk/solid/password-input'
import { Switch, SwitchThumb } from '@ui-sdk/solid/switch'
import type { JSX } from '@solidjs/web'
import { lazy, Loading, Show } from 'solid-js'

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

export interface NumberField extends Common {
  kind: 'number'
  value: number
  unit?: string
  /** What the box says at 0 when 0 means unset, such as "No limit". */
  none?: string
  onChange: (value: number) => void
}

export interface SelectField extends Common {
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

export interface ChecksField extends Common {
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
  find: (text: string, signal?: AbortSignal) => Promise<Array<Option>>
  onChange: (value: string) => void
}

export interface FileField extends Common {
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
const SelectBox = lazy(() => import('./select-field'))
const FileBox = lazy(() => import('./file-field'))
const NumberBox = lazy(() => import('./number-field'))
const ChecksBox = lazy(() => import('./checks-field'))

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

function control(field: FieldProps): JSX.Element {
  switch (field.kind) {
    case 'text':
    case 'code':
      return <TextBox field={field} />
    case 'secret':
      return <SecretBox field={field} />
    case 'number':
      return (
        <Loading fallback={<Input class="in num" disabled />}>
          <NumberBox field={field} />
        </Loading>
      )
    case 'select':
      return (
        <Loading fallback={<Input class="in w" disabled />}>
          <SelectBox field={field} />
        </Loading>
      )
    case 'file':
      return (
        <Loading fallback={<Input class="in w" disabled />}>
          <FileBox field={field} />
        </Loading>
      )
    case 'search':
      return (
        <Loading fallback={<Input class="in w" disabled />}>
          <SearchBox field={field} />
        </Loading>
      )
    case 'toggle':
      return <Flip field={field} />
    case 'checks':
      return (
        <Loading>
          <ChecksBox field={field} />
        </Loading>
      )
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
