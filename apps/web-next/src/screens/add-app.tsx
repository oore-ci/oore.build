// Add app: pick the repository; its name and branch are filled in.
import type { SourceRepository } from '@oore/client/models'
import { createProject, listSourceRepositories } from '@oore/client/operations'
import { useNavigate } from '@solidjs/router'
import { useMutation } from '@tanstack/solid-query'
import { createSignal } from 'solid-js'
import { client } from '../data/client'
import { links } from '../data/links'
import { refresh } from '../data/refresh'
import { refusal } from '../data/refusal'
import { Field, Sheet } from '../kit'

const MATCHES = 20

export function AddApp(props: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const seen = new Map<string, SourceRepository>()
  const [repositoryId, setRepositoryId] = createSignal('')
  const [typedName, setTypedName] = createSignal<string>()
  const [typedBranch, setTypedBranch] = createSignal<string>()

  const repository = () => seen.get(repositoryId())
  const name = () =>
    typedName() ?? repository()?.full_name.split('/').at(-1) ?? ''
  const branch = () => typedBranch() ?? repository()?.default_branch ?? ''

  const find = async (text: string) => {
    const found = await listSourceRepositories({
      client: client(),
      query: { q: text.trim() || undefined, limit: MATCHES },
    })
    for (const each of found.repositories) seen.set(each.id, each)
    return found.repositories.map((each) => ({
      id: each.id,
      title: each.full_name,
    }))
  }
  const add = useMutation(() => ({
    mutationFn: () =>
      createProject({
        client: client(),
        body: {
          name: name().trim(),
          repository_id: repositoryId(),
          default_branch: branch().trim() || undefined,
        },
      }),
    onSuccess: () => refresh('Projects', 'Pipelines'),
  }))
  const done = async () => {
    if (!repositoryId() || !name().trim()) return
    try {
      const made = await add.mutate()
      props.onClose()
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
      error={
        add.isError ? refusal(add.error, 'Could not add the app') : undefined
      }
      onClose={props.onClose}
      onDone={() => void done()}
    >
      <Field
        kind="search"
        label="Repository"
        value={repositoryId()}
        none="No repositories"
        find={find}
        onChange={setRepositoryId}
      />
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
