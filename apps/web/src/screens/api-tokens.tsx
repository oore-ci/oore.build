// API tokens: what tools and scripts sign in with. A new token's value is
// shown once, right after it is made.
import type { ApiTokenSummary } from '@oore/client/models'
import {
  listApiTokensOptions,
  listProjectsOptions,
  listUsersOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared, when } from '../data/cache'
import { client } from '../data/client'
import { seesEveryApp } from '../data/permissions'
import { refusal } from '../data/refusal'
import { session } from '../data/session'
import { nowSeconds } from '../data/time'
import { useTokenActions } from '../data/token-actions'
import {
  ABILITIES,
  EXPIRIES,
  newToken,
  sortedTokens,
  tokenBody,
  tokenLine,
  tokenRoles,
  tokenStanding,
  works,
  type TokenEdit,
} from '../data/tokens'
import { isService, userName } from '../data/users'
import {
  Copy,
  Field,
  Menu,
  Page,
  Row,
  Section,
  Sheet,
  useOverlays,
} from '../kit'

const MOST = 100
/** Reading is what every token can do, so it never asks first. */
const ASKING = ABILITIES.filter((ability) => ability.id !== 'read')

export default function ApiTokens() {
  const overlays = useOverlays()
  const actions = useTokenActions()
  const own = () => session().role
  const admin = () => seesEveryApp(own())
  const listed = useQuery(() =>
    scoped(listApiTokensOptions({ client: client(), query: { limit: MOST } })),
  )
  const apps = useQuery(() =>
    spared(
      scoped(listProjectsOptions({ client: client(), query: { limit: 100 } })),
    ),
  )
  // Only admins may list accounts, so only they offer a service account.
  const accounts = useQuery(() =>
    when(
      spared(
        scoped(listUsersOptions({ client: client(), query: { limit: 200 } })),
      ),
      admin(),
    ),
  )
  const services = createMemo(() =>
    (answer(accounts, admin())?.users ?? []).filter(
      (user) => isService(user) && user.status !== 'disabled',
    ),
  )
  const tokens = createMemo(() => sortedTokens(listed.data?.tokens ?? []))
  const working = createMemo(() => tokens().filter(works))
  const ended = createMemo(() => tokens().filter((token) => !works(token)))

  const [edit, setEdit] = createSignal<TokenEdit>()
  const [made, setMade] = createSignal<{ name: string; value: string }>()
  const change = (next: Partial<TokenEdit>) =>
    setEdit((now) => (now ? { ...now, ...next } : now))
  const roles = () => {
    const account = services().find((user) => user.id === edit()?.actsAs)
    return tokenRoles(own(), account?.role)
  }

  const asking = () =>
    ASKING.filter((ability) => (edit()?.abilities ?? []).includes(ability.id))

  const open = () => {
    actions.create.reset()
    setEdit(newToken(own() === 'qa_viewer' ? 'qa_viewer' : 'developer'))
  }
  const create = async () => {
    const now = edit()
    if (!now) return
    try {
      const token = await actions.create.mutate(tokenBody(now, nowSeconds()))
      setMade({ name: token.name, value: token.token })
      setEdit(undefined)
    } catch {
      // The sheet stays open and says so.
    }
  }
  const revoke = async (token: ApiTokenSummary) => {
    const yes = await overlays.confirm({
      title: `Revoke ${token.name}?`,
      consequence: 'Anything using it loses access at once.',
      verb: 'Revoke',
    })
    if (!yes) return
    try {
      await actions.revoke.mutate(token.id)
      overlays.notify(`${token.name} is revoked`)
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not revoke the token'))
    }
  }

  return (
    <Page title="API tokens" action={{ verb: 'Create token', onAct: open }}>
      <Show when={made()}>
        {(token) => (
          <Section
            title="Copy it now"
            action={{ verb: 'Done', onAct: () => setMade(undefined) }}
          >
            <Row state="need" title={token().name}>
              <Copy value={token().value} label="Token" />
            </Row>
          </Section>
        )}
      </Show>
      <Section title="Tokens" count={working().length}>
        <For each={working()} keyed={(token) => token.id}>
          {(token) => (
            <Row title={token().name} meta={tokenLine(token())}>
              {tokenStanding(token(), nowSeconds())}
              <Menu
                label={`Actions for ${token().name}`}
                items={[{ title: 'Revoke', onAct: () => void revoke(token()) }]}
              />
            </Row>
          )}
        </For>
      </Section>
      <Show when={ended().length > 0}>
        <Section title="Ended" count={ended().length}>
          <For each={ended()} keyed={(token) => token.id}>
            {(token) => (
              <Row title={token().name} meta={tokenLine(token())}>
                {tokenStanding(token(), nowSeconds())}
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Sheet
        open={edit() !== undefined}
        title="Create token"
        verb="Create"
        pending={actions.create.isPending}
        error={
          actions.create.isError
            ? refusal(actions.create.error, 'Could not create the token')
            : undefined
        }
        onClose={() => setEdit(undefined)}
        onDone={() => void create()}
      >
        <Field
          kind="text"
          label="Name"
          value={edit()?.name ?? ''}
          onChange={(name) => change({ name })}
        />
        <Show when={services().length > 0}>
          <Field
            kind="select"
            label="Acts as"
            value={edit()?.actsAs ?? ''}
            options={[
              { id: '', title: 'Me' },
              ...services().map((user) => ({
                id: user.id,
                title: userName(user),
              })),
            ]}
            onChange={(actsAs) => {
              const account = services().find((user) => user.id === actsAs)
              const allowed = tokenRoles(own(), account?.role)
              const kept = allowed.find((role) => role.id === edit()?.role)
              change({ actsAs, role: (kept ?? allowed[0]).id })
            }}
          />
        </Show>
        <Field
          kind="select"
          label="Role"
          value={edit()?.role ?? 'developer'}
          options={roles()}
          onChange={(next) => {
            const role = roles().find((each) => each.id === next)
            if (role) change({ role: role.id })
          }}
        />
        <Field
          kind="select"
          label="Expires"
          value={edit()?.expiry ?? '90'}
          options={EXPIRIES}
          onChange={(expiry) => change({ expiry })}
        />
        <Field
          kind="checks"
          label="Can"
          value={edit()?.abilities ?? []}
          options={ABILITIES}
          onChange={(abilities) => change({ abilities })}
        />
        <Show when={asking().length > 0}>
          <Field
            kind="checks"
            label="Asks first"
            value={edit()?.asks ?? []}
            options={asking()}
            onChange={(asks) => change({ asks })}
          />
        </Show>
        <Show when={(answer(apps)?.projects ?? []).length > 1}>
          <Field
            kind="checks"
            label="Only these apps"
            value={edit()?.apps ?? []}
            options={(answer(apps)?.projects ?? []).map((app) => ({
              id: app.id,
              title: app.name,
            }))}
            onChange={(chosen) => change({ apps: chosen })}
          />
        </Show>
      </Sheet>
    </Page>
  )
}
