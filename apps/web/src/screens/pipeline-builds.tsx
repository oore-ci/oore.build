// What a pipeline with no file builds, a row in its setup. People who can
// edit the pipeline change the command and the files it keeps from here.
import type { Pipeline } from '@oore/client/models'
import { For, Show } from 'solid-js'
import { usePipelineActions } from '../data/pipeline-actions'
import {
  type BuildEdit,
  buildChanges,
  buildEditOf,
} from '../data/pipeline-build'
import { platformName } from '../data/pipelines'
import { Button, Field, Row, Sheet, useOverlays } from '../kit'
import { useSheetDraft } from './screen-helpers'

export function PipelineBuilds(props: {
  pipeline: Pipeline
  /** What it builds, in a line. */
  line: string
  edits: boolean
}) {
  const overlays = useOverlays()
  const actions = usePipelineActions(() => props.pipeline.id)
  const sheet = useSheetDraft<BuildEdit>(actions.update)
  const open = () => sheet.open(buildEditOf(props.pipeline))
  const typed = (platform: string, command: string) => {
    const now = sheet.draft()
    if (!now) return
    sheet.patch({
      commands: now.commands.map((each) =>
        each.platform === platform ? { ...each, command } : each,
      ),
    })
  }
  const save = async () => {
    const now = sheet.draft()
    if (!now) return
    try {
      await actions.update.mutate(buildChanges(props.pipeline, now))
      sheet.close()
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
        open={sheet.isOpen()}
        title="Builds"
        verb="Save"
        pending={actions.update.isPending}
        error={sheet.error(actions.update)}
        onClose={sheet.close}
        onDone={() => void save()}
      >
        <For each={sheet.draft()?.commands} keyed={(each) => each.platform}>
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
          value={sheet.draft()?.files ?? ''}
          onChange={sheet.field('files')}
        />
      </Sheet>
    </>
  )
}
