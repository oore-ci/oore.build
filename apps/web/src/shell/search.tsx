// The sidebar's Search button. Opens with a click or with Cmd or Ctrl + K.
// The palette itself loads on first use.
import { Button } from '@ui-sdk/solid/button'
import { useShortcut, useShortcutHint } from '@ui-sdk/solid/shortcuts'
import { createSignal, lazy, Loading, Show } from 'solid-js'

const Palette = lazy(() => import('./palette'))

export function Search() {
  const [wanted, setWanted] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  const show = () => {
    setWanted(true)
    setOpen(true)
  }
  useShortcut('mod+k', show, { description: 'Search' })
  const hint = useShortcutHint('mod+k')
  return (
    <>
      <Button
        class="find"
        aria-keyshortcuts={hint.ariaKeyshortcuts()}
        onClick={show}
      >
        <span>Search</span>
        <span>{hint.text()}</span>
      </Button>
      <Show when={wanted()}>
        <Loading>
          <Palette open={open()} onOpenChange={setOpen} />
        </Loading>
      </Show>
    </>
  )
}
