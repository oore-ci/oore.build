// Add app: pick the repository, or on a Local Only Oore type the folder; its
// name and branch are filled in.
import type { SourceRepository } from '@oore/client/models'
import { listSourceRepositories } from '@oore/client/operations'
import { useNavigate } from '@solidjs/router'
import { createEffect, createSignal, onFlush, Show } from 'solid-js'
import { addAppRefusal, appRequest, folderName } from '../data/add-app'
import { client } from '../data/client'
import { links } from '../data/links'
import { useAddApp } from '../data/use-add-app'
import { Field, Sheet } from '../kit'

const MATCHES = 20

export function AddApp(props: {
  open: boolean
  /** Apps come from a folder on this Mac, not from a connected repository. */
  folder: boolean
  /** The folder `oore setup` was told the app is in. */
  path?: string
  onClose: () => void
}) {
  const navigate = useNavigate()
  const add = useAddApp()
  const seen = new Map<string, SourceRepository>()
  const [repositoryId, setRepositoryId] = createSignal('')
  const [path, setPath] = createSignal(() => props.path ?? '')
  const [typedName, setTypedName] = createSignal<string>()
  const [typedBranch, setTypedBranch] = createSignal<string>()

  const resetDraft = () => {
    add.reset()
    setRepositoryId('')
    setPath(props.path ?? '')
    setTypedName(undefined)
    setTypedBranch(undefined)
  }
  createEffect(
    () => props.open,
    (open) => {
      if (open) resetDraft()
    },
  )

  const repository = () => seen.get(repositoryId())
  const name = () =>
    typedName() ??
    (props.folder
      ? folderName(path())
      : (repository()?.full_name.split('/').at(-1) ?? ''))
  const branch = () => typedBranch() ?? repository()?.default_branch ?? ''

  const find = async (text: string, signal?: AbortSignal) => {
    const found = await listSourceRepositories({
      client: client(),
      query: { q: text.trim() || undefined, limit: MATCHES },
      signal,
    })
    for (const each of found.repositories) seen.set(each.id, each)
    return found.repositories.map((each) => ({
      id: each.id,
      title: each.full_name,
    }))
  }
  const done = async () => {
    const body = appRequest({
      folder: props.folder,
      path: path(),
      repositoryId: repositoryId(),
      name: name(),
      branch: branch(),
    })
    if (!body) return
    try {
      const made = await add.mutate(body)
      onFlush(() => props.onClose())
      navigate(links.app(made.project.id) ?? links.home())
    } catch {
      // The sheet stays open and says so.
    }
  }

  return (
    <Sheet
      open={props.open}
      title="Add app"
      verb="Add app"
      pending={add.isPending}
      error={add.isError ? addAppRefusal(add.error) : undefined}
      onClose={() => {
        resetDraft()
        props.onClose()
      }}
      onDone={() => void done()}
    >
      <Show
        when={props.folder}
        fallback={
          <Field
            kind="search"
            label="Repository"
            value={repositoryId()}
            none="No repositories"
            find={find}
            onChange={setRepositoryId}
          />
        }
      >
        <Field
          kind="code"
          label="Path"
          value={path()}
          placeholder="/Users/you/code/my_app"
          onChange={setPath}
        />
      </Show>
      <Field kind="text" label="Name" value={name()} onChange={setTypedName} />
      <Field
        kind="code"
        label="Default branch"
        value={branch()}
        onChange={setTypedBranch}
      />
    </Sheet>
  )
}
