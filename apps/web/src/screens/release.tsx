// One release: where it stands in its store, what comes next, what the
// store said, and everything that happened to it.
import type { ReleaseAction, ReleaseDetailResponse } from '@oore/client/models'
import { getReleaseOptions } from '@oore/client/solid-query'
import { useParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { refusal } from '../data/refusal'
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
import { usePromotion } from './release-promote'

function ReleasePage(props: { detail: ReleaseDetailResponse }) {
  const overlays = useOverlays()
  const release = () => props.detail.release
  const send = useReleaseAction(() => release().id)
  /** The share typed into the rollout sheet, in percent. */
  const [share, setShare] = createSignal<number>()
  const [tried, setTried] = createSignal(false)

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

  const act = async (action: ReleaseAction, fraction?: number) => {
    const copy: ActionCopy = ACTIONS[action]
    try {
      await send.mutate({ action, fraction })
      overlays.notify(copy.done)
      return true
    } catch (cause) {
      if (fraction === undefined) {
        overlays.notify(refusal(cause, `Could not ${copy.verb.toLowerCase()}`))
      }
      return false
    }
  }
  const choose = async (action: ReleaseAction) => {
    const copy: ActionCopy = ACTIONS[action]
    if (action === 'raise') {
      setTried(false)
      send.reset()
      setShare(
        Math.round(
          (release().next_fraction ?? release().rollout_fraction) * 100,
        ),
      )
      return
    }
    if (copy.ask) {
      const yes = await overlays.confirm({
        title: copy.ask.title,
        consequence: copy.ask.consequence(release()),
        verb: copy.verb,
      })
      if (!yes) return
    }
    await act(action)
  }
  const wrongShare = () =>
    rolloutError(share() ?? Number.NaN, release().rollout_fraction)
  const raise = async () => {
    setTried(true)
    const typed = share()
    if (typed === undefined || wrongShare()) return
    if (await act('raise', typed / 100)) setShare(undefined)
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
        open={share() !== undefined}
        title={`Roll out ${versionLabel(release())}`}
        verb="Update rollout"
        pending={send.isPending}
        error={
          send.isError ? refusal(send.error, 'Could not update') : undefined
        }
        onClose={() => setShare(undefined)}
        onDone={() => void raise()}
      >
        <Field
          kind="number"
          label="Roll out to"
          unit="%"
          value={share() ?? 0}
          error={tried() ? wrongShare() : undefined}
          onChange={setShare}
        />
      </Sheet>
    </Page>
  )
}

function Loaded(props: { releaseId: string }) {
  const found = useQuery(() =>
    scoped(
      getReleaseOptions({
        client: client(),
        path: { release_id: props.releaseId },
      }),
    ),
  )
  return (
    <Show when={found.data}>
      {(detail) => <ReleasePage detail={detail()} />}
    </Show>
  )
}

export default function ReleaseScreen() {
  const params = useParams()
  return (
    <Show when={params.releaseId} keyed>
      {(releaseId) => <Loaded releaseId={releaseId} />}
    </Show>
  )
}
