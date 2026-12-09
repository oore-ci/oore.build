// The sidebar's Search button. Opens with a click or with Cmd or Ctrl + K.
// The palette itself loads on first use.
import { createSignal, lazy, Loading, onSettled, Show } from 'solid-js'

const Palette = lazy(() => import('./palette'))

export function Search() {
  const [wanted, setWanted] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  const show = () => {
    setWanted(true)
    setOpen(true)
  }
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent)
  onSettled(() => {
    const onKey = (event: KeyboardEvent) => {
      const held = mac ? event.metaKey : event.ctrlKey
      if (event.key.toLowerCase() !== 'k' || !held) return
      event.preventDefault()
      show()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return (
    <>
      <button type="button" class="find" onClick={show}>
        <span>Search</span>
        <span>{mac ? '⌘K' : 'Ctrl K'}</span>
      </button>
      <Show when={wanted()}>
        <Loading>
          <Palette open={open()} onOpenChange={setOpen} />
        </Loading>
      </Show>
    </>
  )
}
