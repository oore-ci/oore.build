// What a pipeline with no file builds, a row in its setup. People who can
// edit the pipeline change the command and the files it keeps from here.
import type { Pipeline } from '@oore/client/models'
import { createSignal, For, Show, untrack } from 'solid-js'
import { usePipelineActions } from '../data/pipeline-actions'
import {
  type BuildEdit,
  buildChanges,
  buildEditOf,
} from '../data/pipeline-build'
import { platformName } from '../data/pipelines'
import { refusal } from '../data/refusal'
import { Button, Field, Row, Sheet, useOverlays } from '../kit'

export function PipelineBuilds(props: {
  pipeline: Pipeline
  /** What it builds, in a line. */
  line: string
  edits: boolean
}) {
  const overlays = useOverlays()
  const actions = usePipelineActions(() => props.pipeline.id)
  const [edit, setEdit] = createSignal<BuildEdit>()
  const open = () => setEdit(untrack(() => buildEditOf(props.pipeline)))
  const typed = (platform: string, command: string) =>
    setEdit((now) =>
      now
        ? {
            ...now,
            commands: now.commands.map((each) =>
              each.platform === platform ? { ...each, command } : each,
            ),
          }
        : now,
    )
  const save = async () => {
    const now = edit()
    if (!now) return
    try {
      await actions.update.mutate(buildChanges(props.pipeline, now))
      setEdit(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }

  return (
    <>
      <Row title="Builds" meta={props.line}>
        <Show when={props.edits}>
          <Button onClick={open}>Change</Button>
        </Show>
      </Row>
      <Sheet
        open={edit() !== undefined}
        title="Builds"
        verb="Save"
        pending={actions.update.isPending}
        error={
          actions.update.isError
            ? refusal(actions.update.error, 'Could not save')
            : undefined
        }
        onClose={() => setEdit(undefined)}
        onDone={() => void save()}
      >
        <For each={edit()?.commands} keyed={(each) => each.platform}>
          {(each) => (
            <Field
              kind="code"
              label={`${platformName(each().platform)} command`}
              value={each().command}
              onChange={(command) => typed(each().platform, command)}
            />
          )}
        </For>
        <Field
          kind="code"
          label="Files"
          value={edit()?.files ?? ''}
          onChange={(files) =>
            setEdit((now) => (now ? { ...now, files } : now))
          }
        />
      </Sheet>
    </>
  )
}
