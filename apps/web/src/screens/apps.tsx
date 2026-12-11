// Every app, the one built last first.
import { useNavigate, useSearchParams } from '@solidjs/router'
import { createMemo, createSignal, Show, untrack } from 'solid-js'
import { answer } from '../data/answer'
import { appLines } from '../data/apps'
import { askedToAdd } from '../data/add-app'
import { links } from '../data/links'
import { can } from '../data/permissions'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { useAddSampleApp, useAddsFromFolder } from '../data/use-add-app'
import { homeQueries } from '../data/use-needs'
import { Empty, Page, useOverlays, type Act, type MenuItem } from '../kit'
import { AddApp } from './add-app'
import { AppTable } from './app-table'

export default function Apps() {
  const { builds, insights, projects } = homeQueries(false)
  const apps = createMemo(() =>
    appLines(
      projects.data?.projects ?? [],
      answer(insights)?.projects ?? [],
      answer(builds)?.builds ?? [],
    ),
  )
  // `oore setup` ends on this page with the app's folder ready to add.
  const [search, setSearch] = useSearchParams()
  const asked = untrack(() => askedToAdd(search))
  const [adding, setAdding] = createSignal(asked !== undefined)
  const close = () => {
    setAdding(false)
    if (asked !== undefined) {
      setSearch({ openCreate: undefined, repo: undefined }, { replace: true })
    }
  }
  const navigate = useNavigate()
  const overlays = useOverlays()
  const folder = useAddsFromFolder()
  const sample = useAddSampleApp()
  const writes = () => can(session().role, 'projects:write')
  const add = (): Act | undefined =>
    writes() ? { verb: 'Add app', onAct: () => setAdding(true) } : undefined
  const trySample = async () => {
    try {
      const made = await sample.mutate()
      navigate(links.app(made.project.id))
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not add the sample app'))
    }
  }
  // A sample only exists where Oore builds from folders on its own Mac.
  const menu = (): Array<MenuItem> =>
    writes() && folder()
      ? [{ title: 'Add a sample app', onAct: () => trySample() }]
      : []
  return (
    <Page title="Apps" action={add()} menu={menu()}>
      <Show when={apps().length > 0} fallback={<Empty title="No apps yet" />}>
        <AppTable apps={apps()} />
      </Show>
      <AddApp open={adding()} folder={folder()} path={asked} onClose={close} />
    </Page>
  )
}
