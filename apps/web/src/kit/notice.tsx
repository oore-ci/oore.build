// Kit: Notice. One line and one action, for a state that blocks the whole
// app. Only the shell renders it, so a screen cannot add one, and it cannot
// be dismissed: it leaves when the state does.
import { Show } from 'solid-js'
import { ActButton, type Act } from './button'
import { State } from './state'

export interface Blocker {
  is: 'bad' | 'need'
  title: string
  meta?: string
  action: Act
}

export function Notice(props: { blocker: Blocker }) {
  return (
    <div class="notice" role="alert">
      <State is={props.blocker.is} />
      <span class={{ bad: props.blocker.is === 'bad' }}>
        {props.blocker.title}
      </span>
      <span class="m">
        <Show when={props.blocker.meta}>{props.blocker.meta}</Show>
      </span>
      <ActButton act={props.blocker.action} />
    </div>
  )
}
