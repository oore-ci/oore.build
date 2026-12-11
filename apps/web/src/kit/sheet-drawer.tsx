// Loaded on first use: the drawer backing every Sheet.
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

export default function SheetDrawer(props: {
  open: boolean
  title: string
  verb: string
  pending?: boolean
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
