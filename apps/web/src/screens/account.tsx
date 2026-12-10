// The signed-in person's own page: what reaches them, and signing out.
import type { NotificationPreferencesResponse, User } from '@oore/client/models'
import {
  getMeOptions,
  getNotificationPreferencesOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, Show } from 'solid-js'
import {
  accountLine,
  BUILD_EVENTS,
  buildEvents,
  personName,
  withChoice,
} from '../data/account'
import { useAccountActions } from '../data/account-actions'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { switchInstance } from '../data/session-edit'
import { signOut } from '../data/sign-in-actions'
import { Field, Page, Section, useOverlays } from '../kit'
import { useOtherOores } from './other-oores'

export default function Account() {
  const me = useQuery(() => scoped(getMeOptions({ client: client() })))
  const reaches = useQuery(() =>
    spared(scoped(getNotificationPreferencesOptions({ client: client() }))),
  )
  return (
    <Show when={me.data?.user}>
      {(user) => <AccountPage user={user()} reaches={answer(reaches)} />}
    </Show>
  )
}

function AccountPage(props: {
  user: User
  reaches: NotificationPreferencesResponse | undefined
}) {
  const overlays = useOverlays()
  const actions = useAccountActions()
  const [leaving, setLeaving] = createSignal(false)
  const oores = useOtherOores(switchInstance)

  const leave = () => {
    setLeaving(true)
    void signOut()
  }
  const choose = async (
    change: Parameters<typeof withChoice>[1],
  ): Promise<void> => {
    if (!props.reaches) return
    try {
      await actions.save.mutate(withChoice(props.reaches.preferences, change))
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not save'))
    }
  }

  return (
    <Page
      title={personName(props.user)}
      meta={accountLine(props.user)}
      facts={[
        { label: 'Oore', value: new URL(session().instance.baseUrl).host },
      ]}
      menu={[oores.item]}
      action={{
        verb: 'Sign out',
        plain: true,
        pending: leaving(),
        onAct: leave,
      }}
    >
      <Show when={props.reaches}>
        {(reaches) => (
          <>
            <Section title="Tell me about">
              <Field
                kind="select"
                label="Builds I start"
                value={reaches().preferences.my_builds}
                options={BUILD_EVENTS}
                onChange={(id) => {
                  const my_builds = buildEvents(id)
                  if (my_builds) void choose({ my_builds })
                }}
              />
              <Field
                kind="toggle"
                label="Builds waiting for my approval"
                value={reaches().preferences.approvals}
                onChange={(approvals) => void choose({ approvals })}
              />
              <Field
                kind="toggle"
                label="Releases of apps I follow"
                value={reaches().preferences.followed_releases}
                onChange={(followed_releases) =>
                  void choose({ followed_releases })
                }
              />
            </Section>
            <Show when={reaches().email_available}>
              <Section title="By email" aside={reaches().email_address}>
                <Field
                  kind="toggle"
                  label="Each of these"
                  value={reaches().preferences.email}
                  onChange={(email) => void choose({ email })}
                />
                <Field
                  kind="toggle"
                  label="A summary every Monday"
                  value={reaches().preferences.weekly_digest}
                  onChange={(weekly_digest) => void choose({ weekly_digest })}
                />
              </Section>
            </Show>
          </>
        )}
      </Show>
      <oores.Rows />
      <oores.Sheet />
    </Page>
  )
}
