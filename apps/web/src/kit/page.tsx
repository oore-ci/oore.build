// Kit: Page. A title, at most one primary action, and sections of rows.
import type { JSX } from '@solidjs/web'
import { For, lazy, Loading, Show } from 'solid-js'
import { ActButton, Button, type Act } from './button'
import type { MenuItem } from './menu'
import { State, type StateName } from './state'

const LazyMenu = lazy(() =>
  import('./menu').then((module) => ({ default: module.Menu })),
)

export interface Crumb {
  title: string
  href?: string
}

export interface Fact {
  label: string
  value: JSX.Element
}

export function Page(props: {
  title: string
  crumbs?: Array<Crumb>
  /** Counts and values that describe the page, such as "2 running". */
  meta?: string
  state?: { is: StateName; text: string; meta?: string }
  facts?: Array<Fact>
  action?: Act
  menu?: Array<MenuItem>
  unsaved?: {
    count: number
    pending?: boolean
    onDiscard: () => void
    onSave: () => void
  }
  children?: JSX.Element
}) {
  return (
    <div class="page">
      <Show when={props.crumbs?.length}>
        <nav class="crumbs" aria-label="Breadcrumb">
          <For each={props.crumbs} keyed={false}>
            {(crumb, index) => (
              <>
                <Show when={index > 0}> / </Show>
                <Show when={crumb().href} fallback={crumb().title}>
                  <a href={crumb().href}>{crumb().title}</a>
                </Show>
              </>
            )}
          </For>
        </nav>
      </Show>
      <div class="head">
        <div>
          <h1>{props.title}</h1>
          <Show when={props.meta}>
            <div class="sub">{props.meta}</div>
          </Show>
          <Show when={props.state}>
            {(state) => (
              <div class="stateline">
                <State is={state().is} />
                <span class={{ bad: state().is === 'bad' }}>
                  {state().text}
                </span>
                <Show when={state().meta}>
                  <span class="m">{state().meta}</span>
                </Show>
              </div>
            )}
          </Show>
        </div>
        <div class="acts">
          <Show when={props.menu?.length}>
            <Loading>
              <LazyMenu items={props.menu ?? []} />
            </Loading>
          </Show>
          <Show when={props.action}>
            {(action) => <ActButton primary={!action().plain} act={action()} />}
          </Show>
        </div>
      </div>
      <Show when={props.facts?.length}>
        <dl class="facts">
          <For each={props.facts} keyed={(fact) => fact.label}>
            {(fact) => (
              <div>
                <dt>{fact().label}</dt>
                <dd>{fact().value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
      {props.children}
      <Show when={props.unsaved?.count ? props.unsaved : undefined}>
        {(unsaved) => (
          <div class="savebar">
            <span class="m">
              {unsaved().count} unsaved{' '}
              {unsaved().count === 1 ? 'change' : 'changes'}
            </span>
            <span class="acts">
              <Button onClick={() => unsaved().onDiscard()}>Discard</Button>
              <Button
                primary
                pending={unsaved().pending}
                onClick={() => unsaved().onSave()}
              >
                Save
              </Button>
            </span>
          </div>
        )}
      </Show>
    </div>
  )
}
