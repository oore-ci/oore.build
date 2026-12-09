// Kit: Log. The one filled block on a page.
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaScrollToEnd,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from '@ui-sdk/solid/scroll-area'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { Button } from './button'
import { useOverlays } from './overlays'
import { State, type StateName } from './state'

export interface LogLine {
  n: number
  /** Clock time, shown when the reader turns timestamps on. */
  at?: string
  text: string
  kind?: 'cmd' | 'err' | 'dim'
}

/** Lines kept above the first error when the start of a long log is folded. */
const CONTEXT = 6
/**
 * A log is drawn in blocks of this many lines, and only the blocks near the
 * part being read hold their lines, so a log of any length opens at once.
 */
const BLOCK = 200
/**
 * A finished log this short is read whole: it wraps, and has nothing to
 * find in.
 */
const BRIEF = 12
/** How far outside the visible part a block is already drawn. */
const AHEAD = '600px'

function Text(props: { text: string; find: string }) {
  const parts = createMemo(() => {
    const find = props.find
    if (!find) return [props.text]
    const out: Array<string> = []
    const lower = props.text.toLowerCase()
    let at = 0
    for (
      let hit = lower.indexOf(find);
      hit !== -1;
      hit = lower.indexOf(find, at)
    ) {
      out.push(
        props.text.slice(at, hit),
        props.text.slice(hit, hit + find.length),
      )
      at = hit + find.length
    }
    out.push(props.text.slice(at))
    return out
  })
  return (
    <span>
      <For each={parts()} keyed={false}>
        {(part, index) => (
          <Show when={index % 2 === 1} fallback={part()}>
            <mark>{part()}</mark>
          </Show>
        )}
      </For>
    </span>
  )
}

function Block(props: { lines: Array<LogLine>; find: string }) {
  const [place, setPlace] = createSignal<HTMLDivElement>()
  const [near, setNear] = createSignal(false)
  createEffect(place, (element) => {
    if (!element) return undefined
    const watcher = new IntersectionObserver(
      (entries) => setNear(entries.some((entry) => entry.isIntersecting)),
      {
        root: element.closest('[data-slot="scroll-area-viewport"]'),
        rootMargin: AHEAD,
      },
    )
    watcher.observe(element)
    return () => watcher.disconnect()
  })
  return (
    <div class="blk" style={{ '--lines': props.lines.length }} ref={setPlace}>
      <Show when={near()}>
        <For each={props.lines} keyed={(line) => line.n}>
          {(line) => (
            <div class={['ln', line().kind]}>
              <i>{line().n}</i>
              <time>{line().at}</time>
              <Text text={line().text} find={props.find} />
            </div>
          )}
        </For>
      </Show>
    </div>
  )
}

export function Log(props: {
  /** What the log belongs to. View state resets when it changes. */
  of: string
  title: string
  state: StateName
  took?: string
  /** The line that explains a failure, lifted above the log. */
  cause?: string
  lines: Array<LogLine>
  live?: boolean
  onDownload?: () => void
}) {
  // Local view state resets itself when another log is shown: these are
  // signals derived from `of`.
  const [find, setFind] = createSignal(() => (props.of, ''))
  const [unfolded, setUnfolded] = createSignal(() => (props.of, false))
  const [stamps, setStamps] = createSignal(false)
  const [wrap, setWrap] = createSignal(false)

  const brief = () => !props.live && props.lines.length <= BRIEF
  const needle = createMemo(() => find().trim().toLowerCase())
  // Not every source records when a line was written.
  const timed = createMemo(() => props.lines.some((line) => line.at))
  const firstError = createMemo(() =>
    props.lines.findIndex((line) => line.kind === 'err'),
  )
  const folded = createMemo(() =>
    !unfolded() && !needle() && firstError() > CONTEXT * 2
      ? firstError() - CONTEXT
      : 0,
  )
  const shown = createMemo(() => {
    const query = needle()
    if (query) {
      return props.lines.filter((line) =>
        line.text.toLowerCase().includes(query),
      )
    }
    return folded() ? props.lines.slice(folded()) : props.lines
  })
  const blocks = createMemo(() => {
    const lines = shown()
    return Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, at) =>
      lines.slice(at * BLOCK, (at + 1) * BLOCK),
    )
  })
  /** Room for the longest line number. */
  const digits = () => String(props.lines.at(-1)?.n ?? 0).length
  const lineCount = () =>
    props.lines.length === 1 ? '1 line' : `${props.lines.length} lines`
  const overlays = useOverlays()
  const copy = () => {
    const text = props.lines.map((line) => line.text).join('\n')
    void navigator.clipboard.writeText(text).then(
      () => overlays.notify(`${lineCount()} copied`),
      () => overlays.notify('Could not copy the log'),
    )
  }

  return (
    <div class="logwrap">
      <div class="loghead">
        <div class="ttl">
          <State is={props.state} />
          <span class="t">{props.title}</span>
          <span class="m">
            {needle()
              ? `${shown().length} of ${props.lines.length} lines`
              : [props.took, lineCount()].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div class="acts">
          <Show when={!brief()}>
            <input
              class="search"
              type="search"
              aria-label="Find in log"
              placeholder="Find"
              value={find()}
              onInput={(event) => setFind(event.currentTarget.value)}
            />
          </Show>
          <Show when={timed()}>
            <Button
              quiet
              pressed={stamps()}
              onClick={() => setStamps((on) => !on)}
            >
              Time
            </Button>
          </Show>
          <Show when={!brief()}>
            <Button quiet pressed={wrap()} onClick={() => setWrap((on) => !on)}>
              Wrap
            </Button>
          </Show>
          <Button quiet onClick={copy}>
            Copy
          </Button>
          <Show when={props.onDownload}>
            <Button quiet onClick={() => props.onDownload?.()}>
              Download
            </Button>
          </Show>
        </div>
      </div>
      <Show when={props.cause}>
        <div class="cause">
          <span class="t">{props.cause}</span>
        </div>
      </Show>
      <div
        class={['log', { ts: stamps(), wrap: wrap() || brief() }]}
        style={{ '--digits': digits() }}
      >
        <ScrollArea stickToEnd={props.live} type="hover">
          <ScrollAreaViewport
            role="region"
            aria-label={`Log of ${props.title}`}
            tabindex="0"
          >
            <ScrollAreaContent>
              <Show when={folded()}>
                <button
                  type="button"
                  class="fold"
                  onClick={() => setUnfolded(true)}
                >
                  {folded()} earlier lines
                </button>
              </Show>
              <For each={blocks()} keyed={false}>
                {(block) => <Block lines={block()} find={needle()} />}
              </For>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar orientation="vertical">
            <ScrollAreaThumb />
          </ScrollAreaScrollbar>
          <Show when={props.live}>
            <ScrollAreaScrollToEnd class="btn tolatest">
              Latest
            </ScrollAreaScrollToEnd>
          </Show>
        </ScrollArea>
      </div>
    </div>
  )
}
