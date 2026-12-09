// Home: what needs you, what is moving, and how every app is doing.
import type { Build, BuildStatus, Project } from '@oore/client/models'
import { For, Show } from 'solid-js'
import {
  buildState,
  buildTitle,
  inProgress,
  progress,
  workload,
} from '../data/builds'
import { links } from '../data/links'
import { nowSeconds, since } from '../data/time'
import { answer } from '../data/answer'
import { homeQueries, useNeeds } from '../data/use-needs'
import { Button, Empty, Page, Row, Section, Table, type Column } from '../kit'

interface AppLine {
  project: Project
  /** How its newest finished build ended. Absent before the first one. */
  status: BuildStatus | undefined
  /** Its newest build, when that is recent enough to be in the list. */
  latest: Build | undefined
}

const appColumns: [Column<AppLine>, ...Array<Column<AppLine>>] = [
  { title: 'App', cell: (app) => app.project.name },
  {
    title: 'Latest build',
    grow: 2,
    cell: (app) => (app.latest ? buildTitle(app.latest) : ''),
  },
  { title: 'Live', cell: (app) => app.project.live_version ?? '' },
  {
    title: 'Built',
    fit: true,
    keep: true,
    cell: (app) =>
      app.project.last_build_at ? since(app.project.last_build_at) : '',
  },
]

/** Home shows the apps built last; the Apps screen lists every one. */
const HOME_APPS = 8

function byLastBuild(a: Project, b: Project): number {
  return (b.last_build_at ?? 0) - (a.last_build_at ?? 0)
}

export default function Home() {
  const needs = useNeeds()
  const { builds, insights, projects, runners, seesRunners } = homeQueries()

  const moving = () => inProgress(builds.data?.builds ?? [])
  const apps = (): Array<AppLine> => {
    const recent = builds.data?.builds ?? []
    const ended = new Map(
      (answer(insights)?.projects ?? []).map((app) => [
        app.project_id,
        app.last_status,
      ]),
    )
    return [...(projects.data?.projects ?? [])]
      .sort(byLastBuild)
      .slice(0, HOME_APPS)
      .map((project) => ({
        project,
        status: ended.get(project.id),
        latest: recent.find((build) => build.project_id === project.id),
      }))
  }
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
          <Table
            label="Apps"
            columns={appColumns}
            items={apps()}
            id={(app) => app.project.id}
            state={(app) => (app.status ? buildState(app.status) : 'none')}
            href={(app) => links.app(app.project.id)}
          />
        </Show>
      </Section>
    </Page>
  )
}
