// Kit: State. The one glyph that says how a thing is doing. Only `bad` and
// `need` carry colour.
import { Match, Switch } from 'solid-js'

export type StateName = 'ok' | 'run' | 'wait' | 'bad' | 'need' | 'skip' | 'none'

const said = {
  ok: 'Succeeded',
  run: 'Running',
  wait: 'Queued',
  bad: 'Failed',
  need: 'Needs you',
  skip: 'Skipped',
  none: '',
} satisfies Record<StateName, string>

export function State(props: { is: StateName; label?: string }) {
  return (
    <svg
      class={['g', { run: props.is === 'run' }]}
      viewBox="0 0 14 14"
      role="img"
      aria-label={props.label ?? said[props.is]}
      aria-hidden={props.is === 'none' ? 'true' : undefined}
    >
      <Switch>
        <Match when={props.is === 'ok'}>
          <path
            d="M3 7.4l2.6 2.6L11 4.6"
            fill="none"
            stroke="var(--muted)"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </Match>
        <Match when={props.is === 'run'}>
          <circle
            cx="7"
            cy="7"
            r="5"
            fill="none"
            stroke="var(--line)"
            stroke-width="1.6"
          />
          <path
            d="M7 2a5 5 0 0 1 5 5"
            fill="none"
            stroke="var(--ink)"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </Match>
        <Match when={props.is === 'wait'}>
          <circle
            cx="7"
            cy="7"
            r="4.6"
            fill="none"
            stroke="var(--muted)"
            stroke-width="1.4"
            stroke-dasharray="2.2 2.2"
          />
        </Match>
        <Match when={props.is === 'bad'}>
          <circle cx="7" cy="7" r="4.5" fill="var(--bad)" />
        </Match>
        <Match when={props.is === 'need'}>
          <rect
            x="3.4"
            y="3.4"
            width="7.2"
            height="7.2"
            rx="1.2"
            transform="rotate(45 7 7)"
            fill="var(--need)"
          />
        </Match>
        <Match when={props.is === 'skip'}>
          <path
            d="M4 7h6"
            stroke="var(--muted)"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </Match>
      </Switch>
    </svg>
  )
}
