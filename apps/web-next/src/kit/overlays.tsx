// Kit: Confirm, and the one toast stack. Screens reach both through
// useOverlays(); nothing else may open a dialog. The host loads on first
// use, so it costs the first page nothing.
import type { JSX } from '@solidjs/web'
import {
  createContext,
  createSignal,
  lazy,
  Loading,
  Show,
  useContext,
} from 'solid-js'

export interface Ask {
  /** The question, naming the thing: "Delete build #48?" */
  title: string
  /** One sentence on what is lost. */
  consequence: string
  verb: string
  /**
   * The way out, when "Cancel" would be read as the action itself, as it
   * would under "Cancel build #48?".
   */
  keep?: string
}

export interface Overlays {
  /** One short line, shown for a few seconds. */
  notify: (line: string) => void
  /** Destructive actions only. Resolves true when the person confirms. */
  confirm: (ask: Ask) => Promise<boolean>
}

const Context = createContext<Overlays>()
export const useOverlays = () => useContext(Context)

const Host = lazy(() => import('./overlay-host'))

export function OverlayRoot(props: { children: JSX.Element }) {
  const [wanted, setWanted] = createSignal(false)
  let ready: (host: Overlays) => void = () => {}
  const host = new Promise<Overlays>((resolve) => {
    ready = resolve
  })
  const api: Overlays = {
    notify: (line) => {
      setWanted(true)
      void host.then((loaded) => loaded.notify(line))
    },
    confirm: (ask) => {
      setWanted(true)
      return host.then((loaded) => loaded.confirm(ask))
    },
  }
  return (
    <Context value={api}>
      {props.children}
      <Show when={wanted()}>
        <Loading>
          <Host onReady={ready} />
        </Loading>
      </Show>
    </Context>
  )
}
