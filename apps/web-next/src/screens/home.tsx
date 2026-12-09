// Home: what needs you, what is moving, and how every app is doing.
import { For, lazy, Show } from 'solid-js'
import {
  buildState,
  buildTitle,
  inProgress,
  progress,
  workload,
} from '../data/builds'
import { links } from '../data/links'
import { isTester } from '../data/permissions'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import { answer } from '../data/answer'
import { appLines } from '../data/apps'
import { homeQueries, useNeeds } from '../data/use-needs'
import { Button, Empty, Page, Row, Section } from '../kit'
import { AppTable } from './app-table'

/** Home shows the apps built last; the Apps screen lists every one. */
const HOME_APPS = 8

// A tester has their own Home: what to install, not what to fix.
const TesterHome = lazy(() => import('./tester-home'))

export default function Home() {
  return (
    <Show when={isTester(session().role)} fallback={<TeamHome />}>
      <TesterHome />
    </Show>
  )
}

function TeamHome() {
  const needs = useNeeds()
  const { builds, insights, projects, runners, seesRunners } = homeQueries()

  const moving = () => inProgress(builds.data?.builds ?? [])
  const apps = () =>
    appLines(
      projects.data?.projects ?? [],
      answer(insights)?.projects ?? [],
      builds.data?.builds ?? [],
    ).slice(0, HOME_APPS)
  const allBuilds = () => {
    const href = links.builds()
    return href ? { title: 'All builds', href } : undefined
  }
  const allApps = () => {
    const href = links.apps()
    return href ? { title: 'All apps', href } : undefined
  }

  return (
    <Page
      title="Home"
      meta={workload(answer(insights)?.queue, answer(runners, seesRunners()))}
    >
      <Show when={needs().length > 0}>
        <Section title="Needs you" count={needs().length}>
          <For each={needs()} keyed={(need) => need.key}>
            {(need) => (
              <Row state={need().is} title={need().title} meta={need().meta}>
                <Show when={need().href}>
                  {(href) => <Button href={href()}>{need().verb}</Button>}
                </Show>
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Show when={moving().length > 0}>
        <Section title="In progress" all={allBuilds()}>
          <For each={moving()} keyed={(build) => build.id}>
            {(build) => (
              <Row
                state={buildState(build().status)}
                title={build().context?.project_name ?? build().project_id}
                meta={[
                  buildTitle(build()),
                  build().commit_author ??
                    build().trigger_actor ??
                    build().branch,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                href={links.build(build().id)}
              >
                {progress(build(), nowSeconds())}
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Section title="Apps" count={projects.data?.total} all={allApps()}>
        <Show when={apps().length > 0} fallback={<Empty title="No apps yet" />}>
          <AppTable apps={apps()} />
        </Show>
      </Section>
    </Page>
  )
}
