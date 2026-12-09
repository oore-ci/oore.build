// Tester groups: named sets of people a build is sent to in one go.
import type { TesterGroup } from '@oore/client/models'
import {
  listTesterGroupsOptions,
  listUsersOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { refusal } from '../data/refusal'
import { useTesterActions } from '../data/tester-actions'
import {
  candidates,
  editGroup,
  groupBody,
  memberCount,
  memberLine,
  newGroup,
  type GroupEdit,
} from '../data/testers'
import {
  Empty,
  Field,
  Menu,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
} from '../kit'

export default function TesterGroups() {
  const overlays = useOverlays()
  const actions = useTesterActions()
  const listed = useQuery(() =>
    scoped(listTesterGroupsOptions({ client: client() })),
  )
  const people = useQuery(() =>
    spared(
      scoped(listUsersOptions({ client: client(), query: { limit: 200 } })),
    ),
  )
  const groups = () => listed.data?.groups ?? []
  const [edit, setEdit] = createSignal<GroupEdit>()
  const change = (next: Partial<GroupEdit>) =>
    setEdit((now) => (now ? { ...now, ...next } : now))
  const open = (next: GroupEdit) => {
    actions.save.reset()
    setEdit(next)
  }

  const save = async () => {
    const now = edit()
    if (!now) return
    try {
      const saved = await actions.save.mutate({
        id: now.id,
        body: groupBody(now),
      })
      setEdit(undefined)
      overlays.notify(`Saved ${saved.name}`)
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = async (group: TesterGroup) => {
    const yes = await overlays.confirm({
      title: `Delete ${group.name}?`,
      consequence: 'Builds already sent to it stay installed.',
      verb: 'Delete group',
    })
    if (!yes) return
    try {
      await actions.remove.mutate(group.id)
    } catch (cause) {
      overlays.notify(refusal(cause, `Could not delete ${group.name}`))
    }
  }

  return (
    <Page
      title="Tester groups"
      action={{ verb: 'New group', onAct: () => open(newGroup()) }}
    >
      <Section title="Groups" count={groups().length}>
        <For
          each={groups()}
          keyed={(group) => group.id}
          fallback={<Empty title="No tester groups yet" />}
        >
          {(group) => (
            <Row title={group().name} meta={memberLine(group())}>
              {memberCount(group())}
              <Menu
                label={`${group().name} actions`}
                items={[
                  { title: 'Edit', onAct: () => open(editGroup(group())) },
                  { title: 'Delete', onAct: () => void remove(group()) },
                ]}
              />
            </Row>
          )}
        </For>
      </Section>
      <Sheet
        open={edit() !== undefined}
        title={edit()?.id ? 'Edit group' : 'New group'}
        verb="Save"
        pending={actions.save.isPending}
        error={
          actions.save.isError
            ? refusal(actions.save.error, 'Could not save the group')
            : undefined
        }
        onClose={() => setEdit(undefined)}
        onDone={() => void save()}
      >
        <Field
          kind="text"
          label="Name"
          value={edit()?.name ?? ''}
          onChange={(name) => change({ name })}
        />
        <Field
          kind="checks"
          label="Members"
          value={edit()?.members ?? []}
          options={candidates(
            answer(people)?.users ?? [],
            edit()?.members ?? [],
          )}
          onChange={(members) => change({ members })}
        />
      </Sheet>
    </Page>
  )
}
