// Kit: Steps. A build's steps on one time axis. The step that needs
// attention opens first; the screen renders what the open step shows,
// usually its Log.
import {
  visibleWaterfallRows,
  Waterfall,
  WaterfallAxis,
  WaterfallBar,
  WaterfallCell,
  WaterfallColumnHeader,
  WaterfallHeaderRow,
  WaterfallIndicator,
  WaterfallRow,
  WaterfallRowHeader,
  WaterfallTick,
  type WaterfallDataItem,
} from '@ui-sdk/solid/waterfall'
import type { JSX } from '@solidjs/web'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { Section } from './section'
import { State, type StateName } from './state'
import { took } from './took'

export interface Step {
  id: string
  title: string
  state: StateName
  /** Milliseconds from the start of the build. */
  start: number
  /** Milliseconds. */
  duration: number
  parts?: Array<Step>
}

const SECOND = 1000
const MINUTE = 60 * SECOND
/** Tick sizes that land on round clock times. */
const TICK_SIZES = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map(
  (seconds) => seconds * SECOND,
)
const MOST_TICKS = 5

function tickLabel(ms: number): string {
  if (ms === 0) return '0'
  return ms % MINUTE ? `${ms / SECOND}s` : `${ms / MINUTE}m`
}

function flat(steps: Array<Step>): Array<Step> {
  return steps.flatMap((step) => [step, ...flat(step.parts ?? [])])
}

function toItem(step: Step): WaterfallDataItem {
  const item: WaterfallDataItem = {
    value: step.id,
    label: step.title,
    start: step.start,
    duration: step.duration,
  }
  if (step.parts) item.children = step.parts.map(toItem)
  return item
}

export function Steps(props: {
  /** The build these steps belong to. The open step resets when it changes. */
  of: string
  steps: Array<Step>
  /**
   * Renders under the timeline for the open step. It is given an accessor:
   * the same view stays while another step opens or a running one grows.
   */
  children?: (step: () => Step) => JSX.Element
}) {
  const byId = createMemo(
    () => new Map(flat(props.steps).map((step) => [step.id, step])),
  )
  const items = createMemo(() => props.steps.map(toItem))
  const attention = () =>
    props.steps.find((step) => step.state === 'bad' || step.state === 'run')

  // Until the reader picks a step, the one that needs attention is open,
  // and a running build's open step moves on with it. Both signals are
  // derived from `of`, so they reset on their own for another build.
  const of = createMemo(() => props.of)
  const [chosen, setChosen] = createSignal<string | null | undefined>(
    () => (of(), undefined),
  )
  const picked = createMemo(() => {
    const choice = chosen()
    return choice === undefined ? (attention()?.id ?? null) : choice
  })
  const [expanded, setExpanded] = createSignal<Array<string>>(() => {
    of()
    const first = untrack(attention)
    return first?.parts ? [first.id] : []
  })

  const rows = createMemo(() => visibleWaterfallRows(items(), expanded()))
  const open = createMemo(() => {
    const id = picked()
    return id === null ? undefined : byId().get(id)
  })
  const total = createMemo(() =>
    props.steps.reduce(
      (end, step) => Math.max(end, step.start + step.duration),
      0,
    ),
  )
  const tick = createMemo(
    () =>
      TICK_SIZES.find((size) => total() / size <= MOST_TICKS) ??
      TICK_SIZES[TICK_SIZES.length - 1] ??
      MINUTE,
  )
  const ticks = createMemo(
    () =>
      Array.from(
        { length: Math.floor(total() / tick()) + 1 },
        (_, index) => index * tick(),
      ).filter((time) => time < total() * 0.97),
    {
      equals: (a, b) =>
        a.length === b.length && a.every((value, i) => value === b[i]),
    },
  )

  return (
    <Show when={props.steps.length}>
      <Section title="Steps" aside={took(total())}>
        <div
          style={{
            '--tick': `${total() > 0 ? (tick() / total()) * 100 : 100}%`,
          }}
        >
          <Waterfall
            aria-label="Build steps"
            items={items()}
            value={picked()}
            onValueChange={setChosen}
            expanded={expanded()}
            onExpandedChange={setExpanded}
            format={(ms: number) => took(ms)}
          >
            <WaterfallHeaderRow>
              <WaterfallColumnHeader>Step</WaterfallColumnHeader>
              <WaterfallColumnHeader>Took</WaterfallColumnHeader>
              <WaterfallColumnHeader aria-label="Timeline">
                <WaterfallAxis>
                  {() => (
                    <For each={ticks()}>
                      {(time) => (
                        <WaterfallTick time={time}>
                          {tickLabel(time)}
                        </WaterfallTick>
                      )}
                    </For>
                  )}
                </WaterfallAxis>
              </WaterfallColumnHeader>
            </WaterfallHeaderRow>
            <For each={rows()} keyed={(row) => row.item.value}>
              {(row) => (
                <Show when={byId().get(row().item.value)}>
                  {(step) => (
                    <WaterfallRow
                      value={step().id}
                      data-state={step().state}
                      data-skipped={
                        step().state === 'skip' || step().state === 'wait'
                          ? ''
                          : undefined
                      }
                    >
                      <WaterfallRowHeader>
                        <State is={step().state} />
                        <span>{step().title}</span>
                        <Show when={step().parts}>
                          <WaterfallIndicator aria-label="Show parts">
                            <svg
                              width="10"
                              height="10"
                              viewBox="0 0 10 10"
                              aria-hidden="true"
                            >
                              <path
                                d="M4 2.5 6.5 5 4 7.5"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.4"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                              />
                            </svg>
                          </WaterfallIndicator>
                        </Show>
                      </WaterfallRowHeader>
                      <WaterfallCell>
                        <Show
                          when={step().state === 'skip'}
                          fallback={
                            <Show when={step().state !== 'wait'}>
                              {took(step().duration)}
                            </Show>
                          }
                        >
                          Skipped
                        </Show>
                      </WaterfallCell>
                      <WaterfallBar />
                    </WaterfallRow>
                  )}
                </Show>
              )}
            </For>
          </Waterfall>
        </div>
        <Show when={props.children && open()}>
          {(step) => props.children?.(step)}
        </Show>
      </Section>
    </Show>
  )
}
