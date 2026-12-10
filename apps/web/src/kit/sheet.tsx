// Kit: Sheet. The one surface for a form with more than one field: a title,
// Fields, one verb. It slides in from the side on a desktop and rises from
// the bottom on a phone. Sheets never stack.
import type { JSX } from '@solidjs/web'
import { createEffect, createSignal, lazy, Loading, Show } from 'solid-js'

const SheetDrawer = lazy(() => import('./sheet-drawer'))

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
  const [wanted, setWanted] = createSignal(false)
  createEffect(
    () => props.open,
    (open) => {
      if (open) setWanted(true)
    },
  )
  return (
    <Show when={wanted()}>
      <Loading>
        <SheetDrawer
          open={props.open}
          title={props.title}
          verb={props.verb}
          pending={props.pending}
          error={props.error}
          onClose={() => props.onClose()}
          onDone={() => props.onDone()}
        >
          {props.children}
        </SheetDrawer>
      </Loading>
    </Show>
  )
}
