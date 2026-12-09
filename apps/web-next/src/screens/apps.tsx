// Every app, the one built last first.
import { Show } from 'solid-js'
import { answer } from '../data/answer'
import { appLines } from '../data/apps'
import { homeQueries } from '../data/use-needs'
import { Empty, Page } from '../kit'
import { AppTable } from './app-table'

export default function Apps() {
  const { builds, insights, projects } = homeQueries()
  const apps = () =>
    appLines(
      projects.data?.projects ?? [],
      answer(insights)?.projects ?? [],
      answer(builds)?.builds ?? [],
    )
  return (
    <Page title="Apps">
      <Show when={apps().length > 0} fallback={<Empty title="No apps yet" />}>
        <AppTable apps={apps()} />
      </Show>
    </Page>
  )
}
