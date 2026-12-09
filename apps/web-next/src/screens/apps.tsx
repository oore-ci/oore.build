// Every app, the one built last first.
import { createSignal, Show } from 'solid-js'
import { answer } from '../data/answer'
import { appLines } from '../data/apps'
import { can } from '../data/permissions'
import { session } from '../data/session'
import { homeQueries } from '../data/use-needs'
import { Empty, Page, type Act } from '../kit'
import { AddApp } from './add-app'
import { AppTable } from './app-table'

export default function Apps() {
  const { builds, insights, projects } = homeQueries()
  const apps = () =>
    appLines(
      projects.data?.projects ?? [],
      answer(insights)?.projects ?? [],
      answer(builds)?.builds ?? [],
    )
  const [adding, setAdding] = createSignal(false)
  const add = (): Act | undefined =>
    can(session().role, 'projects:write')
      ? { verb: 'Add app', onAct: () => setAdding(true) }
      : undefined
  return (
    <Page title="Apps" action={add()}>
      <Show when={apps().length > 0} fallback={<Empty title="No apps yet" />}>
        <AppTable apps={apps()} />
      </Show>
      <AddApp open={adding()} onClose={() => setAdding(false)} />
    </Page>
  )
}
