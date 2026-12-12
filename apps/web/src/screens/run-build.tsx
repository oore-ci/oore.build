// Run build: which pipeline, which branch, and the workflow when the
// pipeline's file has more than one.
import type { Pipeline, Project } from '@oore/client/models'
import { listPipelineWorkflowsOptions } from '@oore/client/solid-query'
import { useNavigate } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createEffect, createMemo, createSignal, onFlush, Show } from 'solid-js'
import { scoped, when } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { startable, useRunBuild } from '../data/run-build'
import { refusal } from '../data/refusal'
import { Field, Sheet, useOverlays } from '../kit'

export function RunBuild(props: {
  open: boolean
  project: Project
  pipelines: Array<Pipeline>
  /** The pipeline the page is about, when it is about one. */
  pipelineId?: string
  onClose: () => void
}) {
  const navigate = useNavigate()
  const overlays = useOverlays()
  const run = useRunBuild()
  const choices = () => startable(props.pipelines)

  const [pickedPipeline, setPickedPipeline] = createSignal<string>()
  const [typedBranch, setTypedBranch] = createSignal<string>()
  const [pickedWorkflow, setPickedWorkflow] = createSignal<string>()

  const resetDraft = () => {
    run.reset()
    setPickedPipeline(undefined)
    setTypedBranch(undefined)
    setPickedWorkflow(undefined)
  }
  createEffect(
    () => props.open,
    (open) => {
      if (open) resetDraft()
    },
  )

  const pipeline = () => {
    const wanted = pickedPipeline() ?? props.pipelineId
    return choices().find((choice) => choice.id === wanted) ?? choices()[0]
  }
  const branch = () => typedBranch() ?? props.project.default_branch ?? ''

  // Asked once per pipeline, however often the page's answers refresh.
  const asksFor = createMemo(() => {
    const chosen = pipeline()
    return props.open && chosen && !chosen.workflow ? chosen.id : undefined
  })
  const listed = useQuery(() =>
    when(
      scoped(
        listPipelineWorkflowsOptions({
          client: client(),
          path: { pipeline_id: asksFor() ?? '' },
        }),
      ),
      asksFor() !== undefined,
    ),
  )
  // The workflow is only a question when the file offers a choice.
  const workflows = () =>
    !pipeline()?.workflow && listed.isSuccess ? listed.data.workflows : []
  const workflow = () => {
    if (workflows().length < 2) return undefined
    const names = workflows().map((each) => each.name)
    const wanted = pickedWorkflow()
    if (wanted && names.includes(wanted)) return wanted
    const usual = listed.isSuccess ? listed.data.default_workflow : undefined
    return usual && names.includes(usual) ? usual : names[0]
  }

  const start = async () => {
    const chosen = pipeline()
    if (!chosen) return
    try {
      const made = await run.mutate({
        projectId: props.project.id,
        pipelineId: chosen.id,
        branch: branch(),
        workflow: workflow(),
      })
      onFlush(() => props.onClose())
      overlays.notify(`Queued as #${made.build.build_number}`)
      navigate(links.build(made.build.id))
    } catch {
      // The sheet stays open and says so.
    }
  }

  return (
    <Sheet
      open={props.open}
      title={`Run ${props.project.name}`}
      verb="Run build"
      pending={run.isPending}
      error={
        run.isError
          ? refusal(run.error, 'Could not start the build')
          : undefined
      }
      onClose={() => {
        resetDraft()
        props.onClose()
      }}
      onDone={() => void start()}
    >
      <Show when={choices().length > 1}>
        <Field
          kind="select"
          label="Pipeline"
          value={pipeline()?.id ?? ''}
          options={choices().map((choice) => ({
            id: choice.id,
            title: choice.name,
          }))}
          onChange={setPickedPipeline}
        />
      </Show>
      <Field
        kind="code"
        label="Branch"
        value={branch()}
        onChange={setTypedBranch}
      />
      <Show when={workflow()}>
        {(chosen) => (
          <Field
            kind="select"
            label="Workflow"
            value={chosen()}
            options={workflows().map((each) => ({
              id: each.name,
              title: each.name,
            }))}
            onChange={setPickedWorkflow}
          />
        )}
      </Show>
    </Sheet>
  )
}
