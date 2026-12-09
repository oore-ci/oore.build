// Add pipeline: pick one of the repository's pipeline files.
import type { Project } from '@oore/client/models'
import { createPipeline } from '@oore/client/operations'
import { listRepositoryConfigFilesOptions } from '@oore/client/solid-query'
import { useNavigate } from '@solidjs/router'
import { useMutation, useQuery } from '@tanstack/solid-query'
import { createSignal, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { refresh } from '../data/refresh'
import { refusal } from '../data/refusal'
import { Field, Sheet } from '../kit'

/** Stands for "the pipeline runs whichever workflow the push asks for". */
const ANY = ''

export function AddPipeline(props: {
  open: boolean
  project: Project
  onClose: () => void
}) {
  const navigate = useNavigate()
  const listed = useQuery(() => {
    const options = scoped(
      listRepositoryConfigFilesOptions({
        client: client(),
        path: { project_id: props.project.id },
      }),
    )
    return { ...options, enabled: options.enabled && props.open }
  })
  const files = () =>
    (listed.isSuccess ? listed.data.files : []).filter((file) => file.valid)

  const [pickedPath, setPickedPath] = createSignal<string>()
  const [typedPath, setTypedPath] = createSignal('')
  const [typedName, setTypedName] = createSignal<string>()
  const [workflow, setWorkflow] = createSignal(ANY)

  const file = () =>
    files().find((each) => each.path === pickedPath()) ?? files()[0]
  const path = () => file()?.path ?? typedPath().trim()
  const name = () => typedName() ?? file()?.suggested_name ?? ''
  const workflows = () => {
    const names = file()?.workflows ?? []
    return names.length > 1 ? names : []
  }

  const add = useMutation(() => ({
    mutationFn: () =>
      createPipeline({
        client: client(),
        path: { project_id: props.project.id },
        body: {
          name: name().trim(),
          config_path: path(),
          config_path_explicit: true,
          workflow: workflows().includes(workflow()) ? workflow() : undefined,
        },
      }),
    onSuccess: () => refresh('Pipelines', 'Projects'),
  }))
  const done = async () => {
    if (!path() || !name().trim()) return
    try {
      const made = await add.mutate()
      props.onClose()
      navigate(
        links.pipeline(props.project.id, made.pipeline.id) ?? links.home(),
      )
    } catch {
      // The sheet stays open and says so.
    }
  }

  return (
    <Sheet
      open={props.open}
      title={`Add a pipeline to ${props.project.name}`}
      verb="Add pipeline"
      pending={add.isPending}
      error={
        add.isError
          ? refusal(add.error, 'Could not add the pipeline')
          : undefined
      }
      onClose={props.onClose}
      onDone={() => void done()}
    >
      <Show
        when={files().length > 0}
        fallback={
          <Field
            kind="code"
            label="File"
            value={typedPath()}
            placeholder=".oore/release.yaml"
            onChange={setTypedPath}
          />
        }
      >
        <Field
          kind="select"
          label="File"
          value={path()}
          options={files().map((each) => ({ id: each.path, title: each.path }))}
          onChange={setPickedPath}
        />
      </Show>
      <Field kind="text" label="Name" value={name()} onChange={setTypedName} />
      <Show when={workflows().length > 0}>
        <Field
          kind="select"
          label="Workflow"
          value={workflow()}
          options={[
            { id: ANY, title: 'Any' },
            ...workflows().map((each) => ({ id: each, title: each })),
          ]}
          onChange={setWorkflow}
        />
      </Show>
    </Sheet>
  )
}
