import { For, Show } from 'solid-js'
import type { Need } from '../data/needs'
import { Button, Row, Section } from '../kit'

export function NeedsSection(props: {
  needs: Array<Need>
  /** Prefer `need.here` when rendered inside one app's own page. */
  local?: boolean
}) {
  return (
    <Show when={props.needs.length > 0}>
      <Section title="Needs you" count={props.needs.length}>
        <For each={props.needs} keyed={(need) => need.key}>
          {(need) => (
            <Row
              state={need().is}
              title={props.local ? (need().here ?? need().title) : need().title}
              meta={need().meta}
            >
              <Show when={need().href}>
                {(href) => <Button href={href()}>{need().verb}</Button>}
              </Show>
            </Row>
          )}
        </For>
      </Section>
    </Show>
  )
}
