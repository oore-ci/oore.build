// Tester groups: named sets of people a build is sent to in one go.
import type { TesterGroup } from '@oore/client/models'
import {
  listTesterGroupsOptions,
  listUsersOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { For } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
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
import { useActionRunner, useSheetDraft } from './screen-helpers'

export default function TesterGroups() {
  const overlays = useOverlays()
  const runner = useActionRunner()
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
  const sheet = useSheetDraft<GroupEdit>(actions.save)
  const edit = sheet.draft

  const save = async () => {
    const now = edit()
    if (!now) return
    try {
      const saved = await actions.save.mutate({
        id: now.id,
        body: groupBody(now),
      })
      sheet.close()
      overlays.notify(`Saved ${saved.name}`)
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = (group: TesterGroup) =>
    runner.confirmAndRun(
      {
        title: `Delete ${group.name}?`,
        consequence: 'Builds already sent to it stay installed.',
        verb: 'Delete group',
      },
      () => actions.remove.mutate(group.id),
      { failed: `Could not delete ${group.name}` },
    )

  return (
    <Page
      title="Tester groups"
      action={{ verb: 'New group', onAct: () => sheet.open(newGroup()) }}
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
                  {
                    title: 'Edit',
                    onAct: () => sheet.open(editGroup(group())),
                  },
                  { title: 'Delete', onAct: () => void remove(group()) },
                ]}
              />
            </Row>
          )}
        </For>
      </Section>
      <Sheet
        open={sheet.isOpen()}
        title={edit()?.id ? 'Edit group' : 'New group'}
        verb="Save"
        pending={actions.save.isPending}
        error={sheet.error(actions.save, 'Could not save the group')}
        onClose={sheet.close}
        onDone={() => void save()}
      >
        <Field
          kind="text"
          label="Name"
          value={edit()?.name ?? ''}
          onChange={sheet.field('name')}
        />
        <Field
          kind="checks"
          label="Members"
          value={edit()?.members ?? []}
          options={candidates(
            answer(people)?.users ?? [],
            edit()?.members ?? [],
          )}
          onChange={sheet.field('members')}
        />
      </Sheet>
    </Page>
  )
}
