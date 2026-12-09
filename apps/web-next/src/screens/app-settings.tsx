// An app's settings: what it signs with, the stores it publishes to, who is
// in it, and its secrets.
import type {
  Project,
  ProjectMember,
  ProjectRole,
  SigningIdentity,
  UpdateProjectAppStoreConnectionRequest,
  UpdateProjectGooglePlayConnectionRequest,
} from '@oore/client/models'
import {
  getProjectStoresOptions,
  listAppStoreConnectKeysOptions,
  listProjectMemberCandidatesOptions,
  listProjectMembersOptions,
  listProjectSecretsOptions,
  listSigningIdentitiesOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import {
  APP_ROLES,
  roleTitle,
  rolesFor,
  useAppActions,
} from '../data/app-actions'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { seesEveryApp } from '../data/permissions'
import { session } from '../data/session'
import { identityLine, usedBy } from '../data/signing'
import { useSigningActions } from '../data/signing-actions'
import { nowSeconds } from '../data/time'
import { refusal } from '../data/refusal'
import {
  Bad,
  Button,
  Field,
  Menu,
  Row,
  Section,
  Sheet,
  useOverlays,
} from '../kit'
import { Secrets } from './secrets'
import { SigningSheet } from './signing-sheet'

type Actions = ReturnType<typeof useAppActions>

const STORES = { appStore: 'App Store', play: 'Google Play' }

/** What a store connection is saved as, and what the store is asked with. */
type Saved =
  | UpdateProjectAppStoreConnectionRequest
  | UpdateProjectGooglePlayConnectionRequest

/** How the last check of a store connection went, as a row draws it. */
function checked(last: { ok: boolean; message: string } | null | undefined) {
  if (!last) return { state: undefined, wrong: undefined }
  return last.ok
    ? { state: 'ok' as const, wrong: undefined }
    : { state: 'bad' as const, wrong: last.message }
}

function Stores(props: { project: Project; actions: Actions }) {
  const overlays = useOverlays()
  const path = () => ({ project_id: props.project.id })
  const asked = useQuery(() =>
    spared(scoped(getProjectStoresOptions({ client: client(), path: path() }))),
  )
  // App Store keys belong to the instance; only its admins can list them.
  const keys = useQuery(() => {
    const options = spared(
      scoped(listAppStoreConnectKeysOptions({ client: client() })),
    )
    return {
      ...options,
      enabled: options.enabled && seesEveryApp(session().role),
    }
  })
  const secrets = useQuery(() =>
    spared(
      scoped(listProjectSecretsOptions({ client: client(), path: path() })),
    ),
  )
  const library = useQuery(() =>
    spared(
      scoped(listSigningIdentitiesOptions({ client: client(), path: path() })),
    ),
  )
  const identities = () => answer(library)?.identities ?? []
  const signing = useSigningActions(() => props.project.id)
  /** The sheet is open: adding ('new') or replacing one identity's files. */
  const [signingSheet, setSigningSheet] = createSignal<
    SigningIdentity | 'new'
  >()
  const replaced = () => {
    const target = signingSheet()
    return target === 'new' ? undefined : target
  }
  const removeIdentity = async (identity: SigningIdentity) => {
    const users = usedBy(identity)
    if (users.length > 0) {
      overlays.notify(`${users.join(', ')} still signs with ${identity.name}`)
      return
    }
    const yes = await overlays.confirm({
      title: `Delete ${identity.name}?`,
      consequence: 'Its certificate or keystore is removed from Oore.',
      verb: 'Delete',
    })
    if (!yes) return
    try {
      await signing.remove.mutate(identity.id)
    } catch {
      overlays.notify(`Could not delete ${identity.name}`)
    }
  }
  const appStore = () => answer(asked)?.app_store ?? undefined
  const play = () => answer(asked)?.google_play ?? undefined
  const keyChoices = () =>
    (answer(keys, seesEveryApp(session().role))?.keys ?? []).map((key) => ({
      id: key.id,
      title: `${key.name} · ${key.key_id}`,
    }))
  const secretChoices = () => {
    const names = (answer(secrets)?.secrets ?? []).map((secret) => secret.name)
    const now = play()?.service_account_secret
    if (now && !names.includes(now)) names.unshift(now)
    return names.map((name) => ({ id: name, title: name }))
  }

  const [editing, setEditing] = createSignal<'appStore' | 'play'>()
  const [keyId, setKeyId] = createSignal('')
  const [appId, setAppId] = createSignal('')
  const [secret, setSecret] = createSignal('')

  const open = (store: 'appStore' | 'play') => {
    if (store === 'appStore') {
      setKeyId(appStore()?.key.id ?? keyChoices()[0]?.id ?? '')
      setAppId(appStore()?.bundle_id ?? '')
    } else {
      setSecret(play()?.service_account_secret ?? secretChoices()[0]?.id ?? '')
      setAppId(play()?.package_name ?? '')
    }
    setEditing(store)
  }
  /** The store is asked at once; what it says shows on the app's row. */
  const ask = async (saved: Saved) => {
    const result =
      'app_store_connect_key_id' in saved
        ? await props.actions.checkAppStore.mutate(saved)
        : await props.actions.checkPlay.mutate(saved)
    return result?.ok ?? false
  }
  const save = async () => {
    const store = editing()
    if (!store) return
    const sent: Saved =
      store === 'appStore'
        ? {
            app_store_connect_key_id: keyId(),
            bundle_id: appId().trim() || null,
          }
        : {
            service_account_secret: secret(),
            package_name: appId().trim() || null,
          }
    try {
      if ('app_store_connect_key_id' in sent) {
        await props.actions.setAppStore.mutate(sent)
      } else {
        await props.actions.setPlay.mutate(sent)
      }
    } catch {
      // The sheet stays open and says so.
      return
    }
    const took = await ask(sent).catch(() => undefined)
    setEditing(undefined)
    overlays.notify(
      took === false ? `Saved. The ${STORES[store]} check failed` : 'Saved',
    )
  }
  const again = async (store: 'appStore' | 'play') => {
    const now = store === 'appStore' ? appStore() : play()
    if (!now) return
    const saved: Saved =
      'key' in now
        ? {
            app_store_connect_key_id: now.key.id,
            bundle_id: now.bundle_id ?? null,
          }
        : {
            service_account_secret: now.service_account_secret,
            package_name: now.package_name ?? null,
          }
    try {
      const took = await ask(saved)
      overlays.notify(
        took
          ? `${STORES[store]} accepts the key`
          : `The ${STORES[store]} check failed`,
      )
    } catch (cause) {
      overlays.notify(refusal(cause, `Could not check ${STORES[store]}`))
    }
  }
  const disconnect = async (store: 'appStore' | 'play') => {
    const name = STORES[store]
    const yes = await overlays.confirm({
      title: `Disconnect ${name}?`,
      consequence: `Pipelines that publish to ${name} with it stop publishing.`,
      verb: 'Disconnect',
    })
    if (!yes) return
    try {
      await (store === 'appStore'
        ? props.actions.clearAppStore.mutate()
        : props.actions.clearPlay.mutate())
      overlays.notify(`${name} disconnected`)
    } catch {
      overlays.notify(`Could not disconnect ${name}`)
    }
  }
  const saving = () =>
    props.actions.setAppStore.isPending ||
    props.actions.setPlay.isPending ||
    (editing() !== undefined &&
      (props.actions.checkAppStore.isPending ||
        props.actions.checkPlay.isPending))
  const refused = () => {
    const asked =
      editing() === 'appStore'
        ? props.actions.setAppStore
        : props.actions.setPlay
    return asked.isError
      ? refusal(asked.error, 'Could not save the connection')
      : undefined
  }
  const menu = (store: 'appStore' | 'play') => [
    { title: 'Check again', onAct: () => void again(store) },
    { title: 'Change', onAct: () => open(store) },
    { title: 'Disconnect', onAct: () => void disconnect(store) },
  ]

  return (
    <Section
      title="Signing and stores"
      action={{ verb: 'Add signing', onAct: () => setSigningSheet('new') }}
    >
      <For each={identities()} keyed={(identity) => identity.id}>
        {(identity) => (
          <Row
            state={
              identityLine(identity(), nowSeconds()).bad ? 'bad' : undefined
            }
            title={identity().name}
            meta={identityLine(identity(), nowSeconds()).text}
          >
            <Menu
              label={`${identity().name} actions`}
              items={[
                {
                  title: 'Replace files',
                  onAct: () => {
                    setSigningSheet(identity())
                  },
                },
                {
                  title: 'Delete',
                  onAct: () => void removeIdentity(identity()),
                },
              ]}
            />
          </Row>
        )}
      </For>
      <SigningSheet
        open={signingSheet() !== undefined}
        project={props.project}
        replaces={replaced()}
        onClose={() => setSigningSheet(undefined)}
      />
      <Row
        state={checked(appStore()?.last_check).state}
        title="App Store"
        meta={
          <Show
            when={checked(appStore()?.last_check).wrong}
            fallback={[appStore()?.key.name, appStore()?.bundle_id]
              .filter(Boolean)
              .join(' · ')}
          >
            {(wrong) => <Bad>{wrong()}</Bad>}
          </Show>
        }
      >
        <Show
          when={appStore()}
          fallback={
            <Show when={keyChoices().length > 0}>
              <Button onClick={() => open('appStore')}>Connect</Button>
            </Show>
          }
        >
          <Menu label="App Store actions" items={menu('appStore')} />
        </Show>
      </Row>
      <Row
        state={checked(play()?.last_check).state}
        title="Google Play"
        meta={
          <Show
            when={checked(play()?.last_check).wrong}
            fallback={[play()?.package_name, play()?.service_account_secret]
              .filter(Boolean)
              .join(' · ')}
          >
            {(wrong) => <Bad>{wrong()}</Bad>}
          </Show>
        }
      >
        <Show
          when={play()}
          fallback={
            <Show when={secretChoices().length > 0}>
              <Button onClick={() => open('play')}>Connect</Button>
            </Show>
          }
        >
          <Menu label="Google Play actions" items={menu('play')} />
        </Show>
      </Row>
      <Sheet
        open={editing() !== undefined}
        title={editing() === 'appStore' ? 'App Store' : 'Google Play'}
        verb="Save"
        pending={saving()}
        error={refused()}
        onClose={() => setEditing(undefined)}
        onDone={() => void save()}
      >
        <Show
          when={editing() === 'appStore'}
          fallback={
            <>
              <Field
                kind="select"
                label="Service account secret"
                value={secret()}
                options={secretChoices()}
                onChange={setSecret}
              />
              <Field
                kind="code"
                label="Package"
                value={appId()}
                placeholder="com.example.app"
                onChange={setAppId}
              />
            </>
          }
        >
          <Field
            kind="select"
            label="Key"
            value={keyId()}
            options={keyChoices()}
            onChange={setKeyId}
          />
          <Field
            kind="code"
            label="Bundle ID"
            value={appId()}
            placeholder="com.example.app"
            onChange={setAppId}
          />
        </Show>
      </Sheet>
    </Section>
  )
}

function Access(props: { project: Project; actions: Actions }) {
  const overlays = useOverlays()
  const path = () => ({ project_id: props.project.id })
  const asked = useQuery(() =>
    scoped(listProjectMembersOptions({ client: client(), path: path() })),
  )
  const [adding, setAdding] = createSignal(false)
  const [person, setPerson] = createSignal('')
  const [role, setRole] = createSignal<ProjectRole>('developer')
  const others = useQuery(() => {
    const options = scoped(
      listProjectMemberCandidatesOptions({ client: client(), path: path() }),
    )
    return { ...options, enabled: options.enabled && adding() }
  })
  const members = () => answer(asked)?.members ?? []
  const choices = () =>
    (others.isSuccess ? others.data.candidates : []).map((candidate) => ({
      id: candidate.id,
      title: candidate.display_name ?? candidate.email,
    }))
  const picked = () => person() || choices()[0]?.id || ''
  const roles = () =>
    rolesFor(
      (others.isSuccess ? others.data.candidates : []).find(
        (candidate) => candidate.id === picked(),
      )?.role,
    )
  const pickedRole = () =>
    roles().find((each) => each.id === role())?.id ?? roles()[0]?.id ?? role()
  const name = (member: ProjectMember) =>
    member.user_display_name ?? member.user_email

  const add = async () => {
    if (!picked()) return
    try {
      await props.actions.addMember.mutate({
        user_id: picked(),
        role: pickedRole(),
      })
      setAdding(false)
      setPerson('')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const change = async (member: ProjectMember, next: ProjectRole) => {
    try {
      await props.actions.changeMember.mutate({
        userId: member.user_id,
        role: next,
      })
      overlays.notify(`${name(member)} is a ${roleTitle(next).toLowerCase()}`)
    } catch {
      overlays.notify(`Could not change ${name(member)}`)
    }
  }
  const remove = async (member: ProjectMember) => {
    const yes = await overlays.confirm({
      title: `Remove ${name(member)}?`,
      consequence: `They lose access to ${props.project.name}.`,
      verb: 'Remove',
    })
    if (!yes) return
    try {
      await props.actions.removeMember.mutate(member.user_id)
    } catch {
      overlays.notify(`Could not remove ${name(member)}`)
    }
  }
  const menu = (member: ProjectMember) => [
    ...rolesFor(member.user_role)
      .filter((each) => each.id !== member.role)
      .map((each) => ({
        title: `Make ${each.title.toLowerCase()}`,
        onAct: () => void change(member, each.id),
      })),
    { title: 'Remove', onAct: () => void remove(member) },
  ]

  return (
    <Section
      title="Access"
      count={members().length}
      action={{ verb: 'Add person', onAct: () => setAdding(true) }}
    >
      <For each={members()} keyed={(member) => member.user_id}>
        {(member) => (
          <Row title={name(member())} meta={roleTitle(member().role)}>
            <Menu label={`${name(member())} actions`} items={menu(member())} />
          </Row>
        )}
      </For>
      <Sheet
        open={adding()}
        title={`Add to ${props.project.name}`}
        verb="Add"
        pending={props.actions.addMember.isPending}
        error={
          props.actions.addMember.isError
            ? refusal(props.actions.addMember.error, 'Could not add them')
            : undefined
        }
        onClose={() => setAdding(false)}
        onDone={() => void add()}
      >
        <Field
          kind="select"
          label="Person"
          value={picked()}
          options={choices()}
          onChange={setPerson}
        />
        <Field
          kind="select"
          label="Role"
          value={pickedRole()}
          options={roles()}
          onChange={(next) =>
            setRole(APP_ROLES.find((each) => each.id === next)?.id ?? role())
          }
        />
      </Sheet>
    </Section>
  )
}

export function AppSettings(props: { project: Project }) {
  const actions = useAppActions(() => props.project.id)
  return (
    <>
      <Stores project={props.project} actions={actions} />
      <Access project={props.project} actions={actions} />
      <Secrets scope={{ projectId: props.project.id }} />
    </>
  )
}
