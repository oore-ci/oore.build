// The builds list narrowed to an app, a branch and a person: one sheet,
// and the line that says what is showing.
import {
  listBuildActorsOptions,
  listProjectsOptions,
} from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQuery } from '@tanstack/solid-query'
import { createMemo } from 'solid-js'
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
import { useSheetDraft } from './screen-helpers'

const MOST_APPS = 100
const MOST_PEOPLE = 100

export function useBuildsFilter() {
  const [search, setSearch] = useSearchParams()
  const sheet = useSheetDraft<BuildsAsked>()
  const edit = sheet.draft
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
      sheet.isOpen(),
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
  const apply = () => {
    const now = edit()
    sheet.closeAnd(() => {
      if (now) setSearch(askedWords(now))
    })
  }

  return {
    /** What the daemon is asked on top of the tab's own filter. */
    query: () => askedQuery(asked()),
    line: () => askedLine(asked(), apps()),
    act: (): Act => ({
      verb: 'Filter',
      plain: true,
      onAct: () => {
        sheet.open(asked())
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
        open={sheet.isOpen()}
        title="Filter builds"
        verb="Show"
        onClose={sheet.close}
        onDone={apply}
      >
        <Field
          kind="select"
          label="App"
          value={edit()?.app || EVERY_APP}
          options={choices()}
          onChange={(app) => sheet.patch({ app: app === EVERY_APP ? '' : app })}
        />
        <Field
          kind="code"
          label="Branch"
          value={edit()?.branch ?? ''}
          onChange={(branch) => sheet.patch({ branch })}
        />
        <Field
          kind="select"
          label="Started by"
          value={edit()?.by || ANYONE}
          options={people()}
          onChange={(by) => sheet.patch({ by: by === ANYONE ? '' : by })}
        />
      </Sheet>
    ),
  }
}
