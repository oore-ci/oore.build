// The machines that build: which are up, what each can take, and what
// stops one from building.
import type { Runner } from '@oore/client/models'
import { listRunnersOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { For, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { can } from '../data/permissions'
import {
  fleet,
  load,
  machine,
  runnerState,
  runnerStatus,
  runnerTrouble,
  unmatched,
} from '../data/runners'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import { Bad, Copy, Empty, Page, Row, Section } from '../kit'

const MOST = 200
const INSTALL = '~/.oore/bin/oore install --profile runner'

function Standing(props: { runner: Runner }) {
  const trouble = () => runnerTrouble(props.runner)
  return (
    <Show
      when={trouble()}
      fallback={load(props.runner) ?? runnerStatus(props.runner, nowSeconds())}
    >
      {(what) => (
        <Show when={runnerState(props.runner) === 'bad'} fallback={what()}>
          <Bad>{what()}</Bad>
        </Show>
      )}
    </Show>
  )
}

export default function Runners() {
  const listed = useQuery(() =>
    scoped(
      listRunnersOptions({
        client: client(),
        query: { limit: MOST, sort: 'name', direction: 'asc' },
      }),
    ),
  )
  const runners = () => listed.data?.runners ?? []
  const stuck = () => {
    const what = listed.data ? unmatched(listed.data) : undefined
    return what ? { is: 'need' as const, text: what } : undefined
  }
  return (
    <Page
      title="Runners"
      meta={
        listed.data && listed.data.total > 0 ? fleet(listed.data) : undefined
      }
      state={stuck()}
    >
      <Show
        when={runners().length > 0}
        fallback={<Empty title="No runners connected" />}
      >
        <Section title="Runners">
          <For each={runners()} keyed={(runner) => runner.id}>
            {(runner) => (
              <Row
                state={runnerState(runner())}
                title={runner().name}
                meta={machine(runner())}
                href={links.runner(runner().id)}
              >
                <Standing runner={runner()} />
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Show when={can(session().role, 'runners:write')}>
        <Section title="Add a runner">
          <Row title="Run on the machine">
            <Copy value={INSTALL} label="Command" />
          </Row>
        </Section>
      </Show>
    </Page>
  )
}
