// Holding an app's releases back: the line that says they are held, and
// the two menu items that freeze and lift.
import { Show } from 'solid-js'
import { seesEveryApp } from '../data/permissions'
import { useFreeze, useFreezeActions } from '../data/promotion-actions'
import { freezeLine, mayLift } from '../data/promotions'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import { Field, Sheet, useOverlays, type MenuItem } from '../kit'
import { useActionRunner, useSheetDraft } from './screen-helpers'

export function useAppFreeze(projectId: () => string, manages: () => boolean) {
  const overlays = useOverlays()
  const run = useActionRunner()
  const held = useFreeze(projectId)
  const actions = useFreezeActions()
  const everyApp = () => seesEveryApp(session().role)
  const sheet = useSheetDraft<{
    reason: string
    every: boolean
    tried: boolean
  }>(actions.freeze)

  const start = () => sheet.open({ reason: '', every: false, tried: false })
  const freeze = async () => {
    sheet.patch({ tried: true })
    const draft = sheet.draft()
    if (!draft || !draft.reason.trim()) return
    try {
      await actions.freeze.mutate({
        projectId: draft.every ? undefined : projectId(),
        reason: draft.reason.trim(),
      })
    } catch {
      // The sheet stays open and says why.
      return
    }
    sheet.close()
    overlays.notify(draft.every ? 'Every app is frozen' : 'Releases are frozen')
  }
  const lift = (freezeId: string) =>
    run.run(() => actions.lift.mutate(freezeId), {
      done: 'Freeze lifted',
      failed: 'Could not lift the freeze',
    })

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
        open={sheet.isOpen()}
        title="Freeze releases"
        verb="Freeze"
        pending={actions.freeze.isPending}
        error={sheet.error(actions.freeze, 'Could not freeze')}
        onClose={sheet.close}
        onDone={() => void freeze()}
      >
        <Field
          kind="text"
          label="Why"
          value={sheet.draft()?.reason ?? ''}
          error={
            sheet.draft()?.tried && !sheet.draft()?.reason.trim()
              ? 'Say why'
              : undefined
          }
          onChange={sheet.field('reason')}
        />
        <Show when={everyApp()}>
          <Field
            kind="toggle"
            label="Every app"
            value={sheet.draft()?.every ?? false}
            onChange={sheet.field('every')}
          />
        </Show>
      </Sheet>
    ),
  }
}
