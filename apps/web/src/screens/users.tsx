// Who is on this instance: people, then the service accounts tools use.
import type { User, UserRole } from '@oore/client/models'
import { listUsersOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, For, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { useUserActions } from '../data/user-actions'
import {
  GIVEN_ROLES,
  givenRole,
  isService,
  otherRoles,
  split,
  standing,
  userEmail,
  userName,
  userState,
} from '../data/users'
import {
  Field,
  Menu,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
  type MenuItem,
} from '../kit'
import { useActionRunner, useSheetDraft } from './screen-helpers'

const MOST = 200

interface Adding {
  /** A person is invited by email; a service account is named. */
  what: 'person' | 'service'
  name: string
  role: UserRole
}

export default function Users() {
  const overlays = useOverlays()
  const runner = useActionRunner()
  const actions = useUserActions()
  const listed = useQuery(() =>
    scoped(listUsersOptions({ client: client(), query: { limit: MOST } })),
  )
  const sorted = createMemo(() => split(listed.data?.users ?? []))
  const sheet = useSheetDraft<Adding>(actions.invite, actions.addService)
  const adding = sheet.draft

  const move = (user: User, role: UserRole, title: string) =>
    runner.run(() => actions.setRole.mutate({ id: user.id, role }), {
      done: `${userName(user)} is now ${title}`,
      failed: 'Could not change the role',
    })
  const disable = (user: User) =>
    runner.confirmAndRun(
      {
        title: `Disable ${userName(user)}?`,
        consequence: isService(user)
          ? 'Its tokens stop working until it is enabled again.'
          : 'They are signed out and cannot sign in until enabled again.',
        verb: 'Disable',
      },
      () => actions.disable.mutate(user.id),
      {
        done: `${userName(user)} is disabled`,
        failed: 'Could not disable the account',
      },
    )
  const enable = (user: User) =>
    runner.run(() => actions.enable.mutate(user.id), {
      done: `${userName(user)} is enabled`,
      failed: 'Could not enable the account',
    })
  const menu = (user: User): Array<MenuItem> => {
    if (user.role === 'owner') return []
    if (user.status === 'disabled') {
      return [{ title: 'Enable', onAct: () => void enable(user) }]
    }
    return [
      ...otherRoles(user).map((role) => ({
        title: `Make ${role.title}`,
        onAct: () => void move(user, role.id, role.title),
      })),
      { title: 'Disable', onAct: () => void disable(user) },
    ]
  }
  const account = (user: () => User) => {
    const items = createMemo(() => menu(user()))
    return (
      <Row
        state={userState(user())}
        title={userName(user())}
        meta={userEmail(user())}
      >
        {standing(user())}
        <Show when={items().length > 0}>
          <Menu label={`Actions for ${userName(user())}`} items={items()} />
        </Show>
      </Row>
    )
  }

  const add = async () => {
    const now = adding()
    if (!now) return
    try {
      if (now.what === 'person') {
        await actions.invite.mutate({ email: now.name.trim(), role: now.role })
        overlays.notify(`Invited ${now.name.trim()}`)
      } else {
        await actions.addService.mutate({
          name: now.name.trim(),
          role: now.role,
        })
        overlays.notify(`Added ${now.name.trim()}`)
      }
      sheet.close()
    } catch {
      // The sheet stays open and says so.
    }
  }
  const sending = () =>
    adding()?.what === 'service' ? actions.addService : actions.invite
  const open = (what: Adding['what']) =>
    sheet.open({ what, name: '', role: 'developer' })

  return (
    <Page
      title="Users"
      action={{ verb: 'Invite person', onAct: () => open('person') }}
    >
      <Section title="People" count={sorted().people.length}>
        <For each={sorted().people} keyed={(user) => user.id}>
          {account}
        </For>
      </Section>
      <Section
        title="Service accounts"
        count={sorted().services.length}
        action={{ verb: 'Add service account', onAct: () => open('service') }}
      >
        <For each={sorted().services} keyed={(user) => user.id}>
          {account}
        </For>
      </Section>
      <Sheet
        open={sheet.isOpen()}
        title={
          adding()?.what === 'service' ? 'Add service account' : 'Invite person'
        }
        verb={adding()?.what === 'service' ? 'Add' : 'Invite'}
        pending={sending().isPending}
        error={sheet.error(sending(), 'Could not add the account')}
        onClose={sheet.close}
        onDone={() => void add()}
      >
        <Field
          kind="text"
          label={adding()?.what === 'service' ? 'Name' : 'Email'}
          value={adding()?.name ?? ''}
          onChange={sheet.field('name')}
        />
        <Field
          kind="select"
          label="Role"
          value={adding()?.role ?? 'developer'}
          options={GIVEN_ROLES}
          onChange={(next) => {
            const role = givenRole(next)
            if (role) sheet.patch({ role })
          }}
        />
      </Sheet>
    </Page>
  )
}
