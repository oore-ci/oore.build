// One release: where it stands in its store, what comes next, what the
// store said, and everything that happened to it.
import type { ReleaseAction, ReleaseDetailResponse } from '@oore/client/models'
import { getReleaseOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { For, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { useReleaseAction } from '../data/release-actions'
import {
  ACTIONS,
  crashLine,
  destination,
  historyTitle,
  nextStep,
  offered,
  percent,
  releaseState,
  rolloutError,
  schedule,
  stateLabel,
  storeSaid,
  versionLabel,
  type ActionCopy,
} from '../data/releases'
import { nowSeconds, since } from '../data/time'
import {
  Field,
  Log,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
  type Act,
  type Crumb,
  type Fact,
  type MenuItem,
} from '../kit'
import { DetailRoute } from './detail-route'
import { usePromotion } from './release-promote'
import { useActionRunner, useSheetDraft } from './screen-helpers'

function ReleasePage(props: { detail: ReleaseDetailResponse }) {
  const overlays = useOverlays()
  const runner = useActionRunner()
  const release = () => props.detail.release
  const send = useReleaseAction(() => release().id)
  /** The share typed into the rollout sheet, in percent. */
  const rolloutSheet = useSheetDraft<{ share: number; tried: boolean }>(send)

  const crumbs = (): Array<Crumb> => [
    { title: 'Apps', href: links.apps() },
    {
      title: release().project_name ?? 'App',
      href: links.appReleases(release().project_id),
    },
  ]
  const console = () =>
    release().store === 'app_store' ? 'App Store Connect' : 'Play Console'
  const facts = (): Array<Fact> => {
    const now = release()
    const staged =
      now.state === 'rolling' ||
      now.state === 'paused' ||
      now.state === 'halted'
    const build = now.build_id ? links.build(now.build_id) : undefined
    const crashes = crashLine(now)
    const plan = schedule(now)
    const frozen = promotion.frozen()
    return [
      ...(staged
        ? [{ label: 'Rollout', value: percent(now.rollout_fraction) }]
        : []),
      ...(crashes ? [{ label: 'Crash rate', value: crashes }] : []),
      ...(staged && plan ? [{ label: 'Schedule', value: plan }] : []),
      ...(build
        ? [
            {
              label: 'Build',
              value: <a href={build}>#{now.build_number ?? 'build'}</a>,
            },
          ]
        : []),
      ...(now.approved_by_email
        ? [{ label: 'Approved by', value: now.approved_by_email }]
        : []),
      ...(frozen ? [{ label: 'Frozen', value: frozen }] : []),
      ...(now.console_url
        ? [
            {
              label: 'Store',
              value: (
                <a href={now.console_url} target="_blank" rel="noreferrer">
                  {console()}
                </a>
              ),
            },
          ]
        : []),
    ]
  }

  const choose = async (action: ReleaseAction) => {
    const copy: ActionCopy = ACTIONS[action]
    if (action === 'raise') {
      rolloutSheet.open({
        share: Math.round(
          (release().next_fraction ?? release().rollout_fraction) * 100,
        ),
        tried: false,
      })
      return
    }
    const messages = {
      done: copy.done,
      failed: `Could not ${copy.verb.toLowerCase()}`,
    }
    if (copy.ask) {
      await runner.confirmAndRun(
        {
          title: copy.ask.title,
          consequence: copy.ask.consequence(release()),
          verb: copy.verb,
        },
        () => send.mutate({ action }),
        messages,
      )
      return
    }
    await runner.run(() => send.mutate({ action }), messages)
  }
  const wrongShare = () =>
    rolloutError(
      rolloutSheet.draft()?.share ?? Number.NaN,
      release().rollout_fraction,
    )
  const raise = async () => {
    rolloutSheet.patch({ tried: true })
    const typed = rolloutSheet.draft()?.share
    if (typed === undefined || wrongShare()) return
    try {
      await send.mutate({ action: 'raise', fraction: typed / 100 })
      rolloutSheet.close()
      overlays.notify(ACTIONS.raise.done)
    } catch {
      // The sheet stays open and says so.
    }
  }

  const can = () => offered(release())
  const promotion = usePromotion(release)
  // A release with nothing of its own to do leads with its promotion.
  const action = (): Act | undefined => {
    const lead = can().lead
    return lead
      ? {
          verb: ACTIONS[lead].verb,
          pending: send.isPending,
          onAct: () => void choose(lead),
        }
      : promotion.act()
  }
  const menu = (): Array<MenuItem> => {
    const promote = can().lead ? promotion.act() : undefined
    return [
      ...(promote?.onAct
        ? [{ title: promote.verb, onAct: promote.onAct }]
        : []),
      ...can().rest.map((other) => ({
        title: ACTIONS[other].verb,
        onAct: () => void choose(other),
      })),
    ]
  }
  const said = () =>
    storeSaid(release()).map((text, index) => ({
      n: index + 1,
      text,
      kind: 'err' as const,
    }))

  return (
    <Page
      title={versionLabel(release())}
      crumbs={crumbs()}
      meta={destination(release())}
      state={{
        is: releaseState(release()),
        text: stateLabel(release()),
        meta: nextStep(release(), nowSeconds()),
      }}
      facts={facts()}
      action={action()}
      menu={menu()}
    >
      <Show when={said().length > 0}>
        <Log of={release().id} title={console()} state="bad" lines={said()} />
      </Show>
      <promotion.Rows />
      <Show when={props.detail.history.length > 0}>
        <Section title="History">
          <For each={props.detail.history} keyed={(entry) => entry.id}>
            {(entry) => (
              <Row
                title={historyTitle(entry())}
                meta={[entry().actor_email, entry().reason]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {since(entry().at)}
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <promotion.Sheet />
      <Sheet
        open={rolloutSheet.isOpen()}
        title={`Roll out ${versionLabel(release())}`}
        verb="Update rollout"
        pending={send.isPending}
        error={rolloutSheet.error(send, 'Could not update')}
        onClose={rolloutSheet.close}
        onDone={() => void raise()}
      >
        <Field
          kind="number"
          label="Roll out to"
          unit="%"
          value={rolloutSheet.draft()?.share ?? 0}
          error={rolloutSheet.draft()?.tried ? wrongShare() : undefined}
          onChange={rolloutSheet.field('share')}
        />
      </Sheet>
    </Page>
  )
}

export default function ReleaseScreen() {
  return (
    <DetailRoute
      param="releaseId"
      ask={(releaseId) =>
        useQuery(() =>
          scoped(
            getReleaseOptions({
              client: client(),
              path: { release_id: releaseId },
            }),
          ),
        )
      }
    >
      {(detail) => <ReleasePage detail={detail()} />}
    </DetailRoute>
  )
}
