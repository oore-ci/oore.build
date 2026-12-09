// Holding an app's releases back: the line that says they are held, and
// the two menu items that freeze and lift.
import { createSignal } from 'solid-js'
import { seesEveryApp } from '../data/permissions'
import { useFreeze, useFreezeActions } from '../data/promotion-actions'
import { freezeLine, mayLift } from '../data/promotions'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import { Field, Sheet, useOverlays, type MenuItem } from '../kit'

export function useAppFreeze(projectId: () => string, manages: () => boolean) {
  const overlays = useOverlays()
  const held = useFreeze(projectId)
  const actions = useFreezeActions()
  const everyApp = () => seesEveryApp(session().role)
  const [open, setOpen] = createSignal(false)
  const [reason, setReason] = createSignal('')
  const [every, setEvery] = createSignal(false)
  const [tried, setTried] = createSignal(false)

  const start = () => {
    setReason('')
    setEvery(false)
    setTried(false)
    setOpen(true)
  }
  const freeze = async () => {
    setTried(true)
    if (!reason().trim()) return
    try {
      await actions.freeze.mutate({
        projectId: every() ? undefined : projectId(),
        reason: reason().trim(),
      })
    } catch {
      // The sheet stays open and says why.
      return
    }
    setOpen(false)
    overlays.notify(every() ? 'Every app is frozen' : 'Releases are frozen')
  }
  const lift = async (freezeId: string) => {
    try {
      await actions.lift.mutate(freezeId)
      overlays.notify('Freeze lifted')
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not lift the freeze'))
    }
  }

  return {
    /** The page's line while releases are held. */
    state: () => {
      const freeze = held()
      return freeze
        ? { is: 'need' as const, ...freezeLine(freeze, nowSeconds()) }
        : undefined
    },
    menu: (): Array<MenuItem> => {
      const freeze = held()
      if (!freeze) {
        return manages() ? [{ title: 'Freeze releases', onAct: start }] : []
      }
      return mayLift(freeze, { manages: manages(), everyApp: everyApp() })
        ? [{ title: 'Lift freeze', onAct: () => void lift(freeze.id) }]
        : []
    },
    Sheet: () => (
      <Sheet
        open={open()}
        title="Freeze releases"
        verb="Freeze"
        pending={actions.freeze.isPending}
        error={
          actions.freeze.isError
            ? refusal(actions.freeze.error, 'Could not freeze')
            : undefined
        }
        onClose={() => setOpen(false)}
        onDone={() => void freeze()}
      >
        <Field
          kind="text"
          label="Why"
          value={reason()}
          error={tried() && !reason().trim() ? 'Say why' : undefined}
          onChange={setReason}
        />
        {everyApp() ? (
          <Field
            kind="toggle"
            label="Every app"
            value={every()}
            onChange={setEvery}
          />
        ) : undefined}
      </Sheet>
    ),
  }
}
