// The signed-in person's own page: what reaches them, and signing out.
import type {
  NotificationPreferences,
  NotificationPreferencesResponse,
  User,
} from '@oore/client/models'
import {
  getMeOptions,
  getNotificationPreferencesOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { action, createOptimistic, createSignal, Show } from 'solid-js'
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
  const [optimistic, setOptimistic] = createOptimistic(
    () => props.reaches?.preferences,
  )
  const preferences = () => optimistic() ?? props.reaches?.preferences

  const leave = () => {
    setLeaving(true)
    void signOut()
  }
  let pending: Promise<void> = Promise.resolve()
  const send = async (
    previous: Promise<void>,
    next: NotificationPreferences,
  ): Promise<void> => {
    try {
      await previous
    } catch {
      // Earlier save already reported its refusal; still send the newest choice.
    }
    await actions.save.mutate(next)
  }
  const choose = (change: Parameters<typeof withChoice>[1]): void => {
    const base = preferences()
    if (!base) return
    const next = withChoice(base, change)
    const run = send(pending, next)
    pending = run
    void action(function* () {
      setOptimistic(next)
      try {
        yield run
      } catch (cause) {
        overlays.notify(refusal(cause, 'Could not save'))
      }
    })()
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
                value={
                  preferences()?.my_builds ?? reaches().preferences.my_builds
                }
                options={BUILD_EVENTS}
                onChange={(id) => {
                  const my_builds = buildEvents(id)
                  if (my_builds) choose({ my_builds })
                }}
              />
              <Field
                kind="toggle"
                label="Builds waiting for my approval"
                value={
                  preferences()?.approvals ?? reaches().preferences.approvals
                }
                onChange={(approvals) => choose({ approvals })}
              />
              <Field
                kind="toggle"
                label="Releases of apps I follow"
                value={
                  preferences()?.followed_releases ??
                  reaches().preferences.followed_releases
                }
                onChange={(followed_releases) => choose({ followed_releases })}
              />
            </Section>
            <Show when={reaches().email_available}>
              <Section title="By email" aside={reaches().email_address}>
                <Field
                  kind="toggle"
                  label="Each of these"
                  value={preferences()?.email ?? reaches().preferences.email}
                  onChange={(email) => choose({ email })}
                />
                <Field
                  kind="toggle"
                  label="A summary every Monday"
                  value={
                    preferences()?.weekly_digest ??
                    reaches().preferences.weekly_digest
                  }
                  onChange={(weekly_digest) => choose({ weekly_digest })}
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
