// One runner: the machine, what it is doing, the build tools it lacks, and
// the few things a person can change about it.
import type { Runner } from '@oore/client/models'
import { getRunnerOptions } from '@oore/client/solid-query'
import { useNavigate } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { For, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { can } from '../data/permissions'
import { useRunnerActions, type RunnerEdit } from '../data/runner-actions'
import {
  cacheSize,
  isCommand,
  labelsFrom,
  labelsText,
  load,
  machine,
  runnerState,
  runnerStatus,
  runnerVersion,
  toolLine,
  toolTroubles,
} from '../data/runners'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import {
  Copy,
  Field,
  Mono,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
  type Act,
  type Fact,
  type MenuItem,
} from '../kit'
import { DetailRoute } from './detail-route'
import { useActionRunner, useSheetDraft } from './screen-helpers'

function RunnerPage(props: { runner: Runner }) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const run = useActionRunner()
  const runner = () => props.runner
  const actions = useRunnerActions(() => runner().id)
  const sheet = useSheetDraft<RunnerEdit>(actions.update)

  const facts = (): Array<Fact> => {
    const caches = cacheSize(runner())
    const version = runnerVersion(runner())
    return [
      ...(caches ? [{ label: 'Caches', value: caches }] : []),
      ...(version ? [{ label: 'Version', value: version }] : []),
    ]
  }
  const writes = () => can(session().role, 'runners:write')
  const editing = (): Act | undefined =>
    writes()
      ? {
          verb: 'Edit',
          onAct: () =>
            sheet.open({
              name: runner().name,
              labels: labelsText(runner()),
              atOnce: runner().max_concurrent_builds ?? 1,
            }),
        }
      : undefined
  const troubles = () => toolTroubles(runner())

  const save = async () => {
    const now = sheet.draft()
    if (!now) return
    try {
      await actions.update.mutate({
        name: now.name.trim(),
        custom_labels: labelsFrom(now.labels),
        max_concurrent_builds: now.atOnce,
      })
      sheet.close()
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const purge = () =>
    run.confirmAndRun(
      {
        title: `Purge caches on ${runner().name}?`,
        consequence:
          'The next build of each app downloads its dependencies again.',
        verb: 'Purge caches',
      },
      () => actions.purge.mutate(),
      {
        done: 'Caches go before its next build',
        failed: 'Could not ask for the purge',
      },
    )
  const remove = () => {
    const name = runner().name
    return run.confirmAndRun(
      {
        title: `Remove ${name}?`,
        consequence: 'It stops taking builds until it is installed again.',
        verb: 'Remove runner',
      },
      async () => {
        await actions.remove.mutate()
        navigate(links.runners())
      },
      { done: `Removed ${name}`, failed: 'Could not remove the runner' },
    )
  }
  const menu = (): Array<MenuItem> =>
    writes()
      ? [
          { title: 'Purge caches', onAct: () => void purge() },
          { title: 'Remove runner', onAct: () => void remove() },
        ]
      : []

  return (
    <Page
      title={runner().name}
      crumbs={[{ title: 'Runners', href: links.runners() }]}
      meta={machine(runner())}
      state={{
        is: runnerState(runner()),
        text: runnerStatus(runner(), nowSeconds()),
        meta: load(runner()),
      }}
      facts={facts()}
      menu={menu()}
    >
      <Show when={troubles().length > 0}>
        <Section title="Build tools" count={troubles().length}>
          <For each={troubles()} keyed={(check) => check.id}>
            {(check) => (
              <Row
                state={check().status === 'missing' ? 'bad' : 'need'}
                title={toolLine(check())}
                meta={[
                  check().detail,
                  check().fix && !isCommand(check().fix ?? '')
                    ? check().fix
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <Show
                  when={
                    check().fix && isCommand(check().fix ?? '')
                      ? check().fix
                      : undefined
                  }
                >
                  {(fix) => <Copy value={fix()} label="Command" />}
                </Show>
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Section title="Setup" action={editing()}>
        <Show when={(runner().labels ?? []).length > 0}>
          <Row title="Labels">
            <Mono>{(runner().labels ?? []).join(' ')}</Mono>
          </Row>
        </Show>
        <Row title="Builds at once">{runner().max_concurrent_builds ?? 1}</Row>
      </Section>
      <Sheet
        open={sheet.isOpen()}
        title={`Edit ${runner().name}`}
        verb="Save"
        pending={actions.update.isPending}
        error={sheet.error(actions.update)}
        onClose={sheet.close}
        onDone={() => void save()}
      >
        <Field
          kind="text"
          label="Name"
          value={sheet.draft()?.name ?? ''}
          onChange={sheet.field('name')}
        />
        <Field
          kind="code"
          label="Labels"
          value={sheet.draft()?.labels ?? ''}
          onChange={sheet.field('labels')}
        />
        <Field
          kind="number"
          label="Builds at once"
          value={sheet.draft()?.atOnce ?? 1}
          onChange={sheet.field('atOnce')}
        />
      </Sheet>
    </Page>
  )
}

export default function RunnerScreen() {
  return (
    <DetailRoute
      param="runnerId"
      ask={(runnerId) =>
        useQuery(() =>
          scoped(
            getRunnerOptions({
              client: client(),
              path: { runner_id: runnerId },
            }),
          ),
        )
      }
    >
      {(found) => <RunnerPage runner={found().runner} />}
    </DetailRoute>
  )
}
