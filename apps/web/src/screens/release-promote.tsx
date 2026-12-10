// Moving a release to the next track: the action that offers it, the
// sheet that asks where and why, and the promotions it already has.
import type { Release } from '@oore/client/models'
import { createSignal, For, Show } from 'solid-js'
import { links } from '../data/links'
import { manages, seesEveryApp } from '../data/permissions'
import {
  useAppRole,
  useFreeze,
  usePromotionActions,
  useTracks,
} from '../data/promotion-actions'
import {
  promotionRefusal,
  promotionsOf,
  promotionSource,
  promotionTargets,
} from '../data/promotions'
import { refusal } from '../data/refusal'
import { versionLabel } from '../data/releases'
import { session } from '../data/session'
import { since } from '../data/time'
import {
  Button,
  Field,
  Row,
  Section,
  Sheet,
  useOverlays,
  type Act,
} from '../kit'

export function usePromotion(release: () => Release) {
  const overlays = useOverlays()
  const projectId = () => release().project_id
  const tracks = useTracks(projectId)
  const role = useAppRole(projectId)
  const held = useFreeze(projectId)
  const actions = usePromotionActions(projectId)

  const owns = () =>
    seesEveryApp(session().role) ||
    (role() ? manages(role() ?? 'viewer') : false)
  const asks = () => owns() || role() === 'developer'
  const source = () => promotionSource(tracks.environments(), release())
  const targets = () => {
    const from = source()
    return from && asks()
      ? promotionTargets(tracks.environments(), from, owns())
      : []
  }
  const [picked, setPicked] = createSignal<string>()
  const [reason, setReason] = createSignal('')
  const target = () =>
    targets().find((track) => track.id === picked()) ?? targets()[0]
  const start = () => {
    setPicked(targets()[0]?.id)
    setReason('')
    actions.promote.reset()
  }
  const promote = async () => {
    const to = target()
    const buildId = release().build_id
    if (!to || !buildId) return
    try {
      const made = await actions.promote.mutate({
        buildId,
        environmentId: to.id,
        reason: reason(),
      })
      setPicked(undefined)
      overlays.notify(
        made.state === 'pending'
          ? `Asked to promote to ${to.name}`
          : `Promoted to ${to.name}`,
      )
    } catch {
      // The sheet stays open and says why.
    }
  }
  const decide = async (promotionId: string, approve: boolean) => {
    try {
      await actions.decide.mutate({ promotionId, approve })
      overlays.notify(approve ? 'Approved' : 'Rejected')
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not decide the promotion'))
    }
  }
  const rows = () => promotionsOf(tracks.promotions(), release().id)

  return {
    /** "Promote to Beta", when this release can take a step forward. */
    act: (): Act | undefined => {
      const next = targets()[0]
      // A promotion that is already on its way is decided, not asked again.
      if (!next || rows().some((row) => row.open)) return undefined
      return { verb: `Promote to ${next.name}`, onAct: start }
    },
    /** Why releases are held, when they are. */
    frozen: () => held()?.reason,
    Rows: () => (
      <Show when={rows().length > 0}>
        <Section title="Promotions">
          <For each={rows()} keyed={(row) => row.id}>
            {(row) => {
              const href = () => {
                const releaseId = row().releaseId
                return releaseId ? links.release(releaseId) : undefined
              }
              return (
                <Row
                  state={row().state}
                  title={row().title}
                  meta={row().meta}
                  href={href()}
                >
                  <Show when={row().decides} fallback={since(row().at)}>
                    <Button
                      pending={actions.decide.isPending}
                      onClick={() => void decide(row().id, false)}
                    >
                      Reject
                    </Button>
                    <Button
                      primary
                      pending={actions.decide.isPending}
                      onClick={() => void decide(row().id, true)}
                    >
                      Approve
                    </Button>
                  </Show>
                </Row>
              )
            }}
          </For>
        </Section>
      </Show>
    ),
    Sheet: () => (
      <Sheet
        open={picked() !== undefined}
        title={`Promote ${versionLabel(release())}`}
        verb={target()?.approval_required ? 'Ask to promote' : 'Promote'}
        pending={actions.promote.isPending}
        error={
          actions.promote.isError
            ? promotionRefusal(actions.promote.error)
            : undefined
        }
        onClose={() => setPicked(undefined)}
        onDone={() => void promote()}
      >
        <Field
          kind="select"
          label="To"
          value={target()?.id ?? ''}
          options={targets().map((track) => ({
            id: track.id,
            title: track.name,
          }))}
          onChange={setPicked}
        />
        <Field
          kind="text"
          label="Reason"
          value={reason()}
          onChange={setReason}
        />
      </Sheet>
    ),
  }
}
