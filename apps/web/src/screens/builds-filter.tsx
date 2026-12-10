// The builds list narrowed to an app, a branch and a person: one sheet,
// and the line that says what is showing.
import {
  listBuildActorsOptions,
  listProjectsOptions,
} from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal } from 'solid-js'
import {
  ANYONE,
  appChoices,
  askedFrom,
  askedLine,
  askedQuery,
  askedWords,
  EVERY_APP,
  isAsked,
  personChoices,
  type BuildsAsked,
} from '../data/build-filter'
import { scoped, spared, when } from '../data/cache'
import { client } from '../data/client'
import { Field, Sheet, type Act, type MenuItem } from '../kit'

const MOST_APPS = 100
const MOST_PEOPLE = 100

export function useBuildsFilter() {
  const [search, setSearch] = useSearchParams()
  const [edit, setEdit] = createSignal<BuildsAsked>()
  const listed = useQuery(() =>
    spared(
      scoped(
        listProjectsOptions({ client: client(), query: { limit: MOST_APPS } }),
      ),
    ),
  )
  const apps = () =>
    (listed.isSuccess ? listed.data : undefined)?.projects ?? []
  const started = useQuery(() =>
    when(
      spared(
        scoped(
          listBuildActorsOptions({
            client: client(),
            query: { limit: MOST_PEOPLE },
          }),
        ),
      ),
      edit() !== undefined,
    ),
  )
  // The selects keep their lists while the other fields are typed in.
  const choices = createMemo(() => appChoices(apps()))
  const people = createMemo(() =>
    personChoices(
      (started.isSuccess ? started.data : undefined)?.actors ?? [],
      askedFrom(search).by,
    ),
  )
  const asked = () => askedFrom(search)
  const set = (part: Partial<BuildsAsked>) =>
    setEdit((now) => (now ? { ...now, ...part } : now))
  const apply = () => {
    const now = edit()
    if (now) setSearch(askedWords(now))
    setEdit(undefined)
  }

  return {
    /** What the daemon is asked on top of the tab's own filter. */
    query: () => askedQuery(asked()),
    line: () => askedLine(asked(), apps()),
    act: (): Act => ({
      verb: 'Filter',
      plain: true,
      onAct: () => {
        setEdit(asked())
      },
    }),
    menu: (): Array<MenuItem> =>
      isAsked(asked())
        ? [
            {
              title: 'Clear filter',
              onAct: () => {
                setSearch({ app: undefined, branch: undefined, by: undefined })
              },
            },
          ]
        : [],
    Sheet: () => (
      <Sheet
        open={edit() !== undefined}
        title="Filter builds"
        verb="Show"
        onClose={() => setEdit(undefined)}
        onDone={apply}
      >
        <Field
          kind="select"
          label="App"
          value={edit()?.app || EVERY_APP}
          options={choices()}
          onChange={(app) => set({ app: app === EVERY_APP ? '' : app })}
        />
        <Field
          kind="code"
          label="Branch"
          value={edit()?.branch ?? ''}
          onChange={(branch) => set({ branch })}
        />
        <Field
          kind="select"
          label="Started by"
          value={edit()?.by || ANYONE}
          options={people()}
          onChange={(by) => set({ by: by === ANYONE ? '' : by })}
        />
      </Sheet>
    ),
  }
}
