// Kit: Sheet. The one surface for a form with more than one field: a title,
// Fields, one verb. It slides in from the side on a desktop and rises from
// the bottom on a phone. Sheets never stack.
import { matchesSheet } from '@ui-sdk/core'
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from '@ui-sdk/solid/drawer'
import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'
import { Button } from './button'

export function Sheet(props: {
  open: boolean
  title: string
  verb: string
  pending?: boolean
  /** Why the daemon refused the whole form. */
  error?: string
  onClose: () => void
  onDone: () => void
  children: JSX.Element
}) {
  return (
    <Drawer
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      side={matchesSheet() ? 'bottom' : 'right'}
    >
      <DrawerBackdrop />
      <DrawerContent>
        <form
          class="sheet"
          onSubmit={(event) => {
            event.preventDefault()
            props.onDone()
          }}
        >
          <DrawerTitle>{props.title}</DrawerTitle>
          <div class="sheetb">{props.children}</div>
          <Show when={props.error}>
            <div class="err bad" role="alert">
              {props.error}
            </div>
          </Show>
          <div class="acts">
            <DrawerClose class="btn">Cancel</DrawerClose>
            <Button primary submit pending={props.pending}>
              {props.verb}
            </Button>
          </div>
        </form>
      </DrawerContent>
    </Drawer>
  )
}
