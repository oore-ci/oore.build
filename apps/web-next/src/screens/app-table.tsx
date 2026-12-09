// Apps as a table, the way Home and the Apps list both show them.
import { Show } from 'solid-js'
import type { AppLine } from '../data/apps'
import { buildState, buildTitle, outcome } from '../data/builds'
import { links } from '../data/links'
import { nowSeconds, since } from '../data/time'
import { Bad, Table, type Column } from '../kit'

function Latest(props: { app: AppLine }) {
  const failed = () => {
    const latest = props.app.latest
    return latest && buildState(latest.status) === 'bad'
      ? outcome(latest, nowSeconds()).bad
      : undefined
  }
  return (
    <Show when={props.app.latest}>
      {(latest) => (
        <Show when={failed()} fallback={buildTitle(latest())}>
          {(how) => (
            <Bad>
              #{latest().build_number} {how().toLowerCase()}
            </Bad>
          )}
        </Show>
      )}
    </Show>
  )
}

const columns: [Column<AppLine>, ...Array<Column<AppLine>>] = [
  { title: 'App', cell: (app) => app.project.name },
  { title: 'Latest build', grow: 2, cell: (app) => <Latest app={app} /> },
  { title: 'Live', cell: (app) => app.project.live_version ?? '' },
  {
    title: 'Built',
    fit: true,
    keep: true,
    cell: (app) =>
      app.project.last_build_at ? since(app.project.last_build_at) : '',
  },
]

export function AppTable(props: { apps: Array<AppLine> }) {
  return (
    <Table
      label="Apps"
      columns={columns}
      items={props.apps}
      id={(app) => app.project.id}
      state={(app) => (app.status ? buildState(app.status) : 'none')}
      href={(app) => links.app(app.project.id)}
    />
  )
}
