// Shared reactive hooks for screens: URL tabs, sheet drafts, action runners,
// unsaved form drafts, paged lists and artifact downloads.
import type { Artifact } from '@oore/client/models'
import { createSignal } from 'solid-js'
import { downloadAddress, installAddress } from '../data/build-actions'
import { refusal } from '../data/refusal'
import { useOverlays } from '../kit'

export {
  usePagedList,
  useSheetDraft,
  useTabParam,
  useUnsavedDraft,
  type SheetMutationState,
  type SheetResettable,
} from './reactive-hooks'

export interface ConfirmCopy {
  title: string
  consequence: string
  verb: string
  keep?: string
}

export interface ActionMessages<Made> {
  done?: string
  describe?: (made: Made) => string | undefined
  failed: string
}

/** Runs async screen actions with optional confirmation and uniform refusal toasts. */
export function useActionRunner() {
  const overlays = useOverlays()
  const run = async <Made>(
    work: () => Promise<Made>,
    messages: ActionMessages<Made>,
  ): Promise<Made | undefined> => {
    try {
      const made = await work()
      const line = messages.describe ? messages.describe(made) : messages.done
      if (line) overlays.notify(line)
      return made
    } catch (cause) {
      overlays.notify(refusal(cause, messages.failed))
      return undefined
    }
  }
  const confirmAndRun = async <Made>(
    ask: ConfirmCopy,
    work: () => Promise<Made>,
    messages: ActionMessages<Made>,
  ): Promise<Made | undefined> => {
    const yes = await overlays.confirm(ask)
    if (!yes) return undefined
    return run(work, messages)
  }
  return { run, confirmAndRun }
}

/** Opens artifact install or download URLs with per-artifact pending state. */
export function useArtifactOpen() {
  const overlays = useOverlays()
  const [openingId, setOpeningId] = createSignal<string>()
  const open = async (file: Artifact, how: 'install' | 'download') => {
    setOpeningId(file.id)
    try {
      location.assign(
        await (how === 'install'
          ? installAddress(file.id)
          : downloadAddress(file.id)),
      )
    } catch (cause) {
      overlays.notify(refusal(cause, `Could not ${how} ${file.name}`))
    } finally {
      setOpeningId((current) => (current === file.id ? undefined : current))
    }
  }
  return { openingId, open }
}
