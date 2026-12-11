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
import { createMemo, createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import {
  APP_ROLES,
  roleTitle,
  rolesFor,
  useAppActions,
} from '../data/app-actions'
import { scoped, spared, when } from '../data/cache'
import { client } from '../data/client'
import { seesEveryApp } from '../data/permissions'
import { session } from '../data/session'
import { identityLine, usedBy } from '../data/signing'
import { useSigningActions } from '../data/signing-actions'
import { nowSeconds } from '../data/time'
import {
  Bad,
  Button,
  Field,
  Menu,
  Row,
  Section,
  Sheet,
  useOverlays,
  type MenuItem,
} from '../kit'
import { useActionRunner, useSheetDraft } from './screen-helpers'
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

function StoreRow(props: {
  title: string
  check: { ok: boolean; message: string } | null | undefined
  connected: boolean
  canConnect: boolean
  details: string
  actions: Array<MenuItem>
  onConnect: () => void
}) {
  const last = () => checked(props.check)
  return (
    <Row
      state={last().state}
      title={props.title}
      meta={
        <Show when={last().wrong} fallback={props.details}>
          {(wrong) => <Bad>{wrong()}</Bad>}
        </Show>
      }
    >
      <Show
        when={props.connected}
        fallback={
          <Show when={props.canConnect}>
            <Button onClick={() => props.onConnect()}>Connect</Button>
          </Show>
        }
      >
        <Menu label={`${props.title} actions`} items={props.actions} />
      </Show>
    </Row>
  )
}

function Stores(props: { project: Project; actions: Actions }) {
  const overlays = useOverlays()
  const runner = useActionRunner()
  const path = () => ({ project_id: props.project.id })
  const asked = useQuery(() =>
    spared(scoped(getProjectStoresOptions({ client: client(), path: path() }))),
  )
  // App Store keys belong to the instance; only its admins can list them.
  const keys = useQuery(() =>
    when(
      spared(scoped(listAppStoreConnectKeysOptions({ client: client() }))),
      seesEveryApp(session().role),
    ),
  )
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
    await runner.confirmAndRun(
      {
        title: `Delete ${identity.name}?`,
        consequence: 'Its certificate or keystore is removed from Oore.',
        verb: 'Delete',
      },
      () => signing.remove.mutate(identity.id),
      { failed: `Could not delete ${identity.name}` },
    )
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

  const storeSheet = useSheetDraft<{
    store: 'appStore' | 'play'
    keyId: string
    secret: string
    appId: string
  }>(props.actions.setAppStore, props.actions.setPlay)
  const storeDraft = storeSheet.draft

  const open = (store: 'appStore' | 'play') => {
    if (store === 'appStore') {
      storeSheet.open({
        store,
        keyId: appStore()?.key.id ?? keyChoices()[0]?.id ?? '',
        secret: '',
        appId: appStore()?.bundle_id ?? '',
      })
      return
    }
    storeSheet.open({
      store,
      keyId: '',
      secret: play()?.service_account_secret ?? secretChoices()[0]?.id ?? '',
      appId: play()?.package_name ?? '',
    })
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
    const draft = storeDraft()
    if (!draft) return
    const sent: Saved =
      draft.store === 'appStore'
        ? {
            app_store_connect_key_id: draft.keyId,
            bundle_id: draft.appId.trim() || null,
          }
        : {
            service_account_secret: draft.secret,
            package_name: draft.appId.trim() || null,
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
    storeSheet.close()
    overlays.notify(
      took === false
        ? `Saved. The ${STORES[draft.store]} check failed`
        : 'Saved',
    )
  }
  const again = (store: 'appStore' | 'play') => {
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
    return runner.run(() => ask(saved), {
      describe: (took) =>
        took
          ? `${STORES[store]} accepts the key`
          : `The ${STORES[store]} check failed`,
      failed: `Could not check ${STORES[store]}`,
    })
  }
  const disconnect = (store: 'appStore' | 'play') => {
    const name = STORES[store]
    return runner.confirmAndRun(
      {
        title: `Disconnect ${name}?`,
        consequence: `Pipelines that publish to ${name} with it stop publishing.`,
        verb: 'Disconnect',
      },
      () =>
        store === 'appStore'
          ? props.actions.clearAppStore.mutate()
          : props.actions.clearPlay.mutate(),
      { done: `${name} disconnected`, failed: `Could not disconnect ${name}` },
    )
  }
  const saving = () =>
    props.actions.setAppStore.isPending ||
    props.actions.setPlay.isPending ||
    (storeSheet.isOpen() &&
      (props.actions.checkAppStore.isPending ||
        props.actions.checkPlay.isPending))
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
        {(identity) => {
          const line = createMemo(() => identityLine(identity(), nowSeconds()))
          return (
            <Row
              state={line().bad ? 'bad' : undefined}
              title={identity().name}
              meta={line().text}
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
          )
        }}
      </For>
      <SigningSheet
        open={signingSheet() !== undefined}
        project={props.project}
        replaces={replaced()}
        onClose={() => setSigningSheet(undefined)}
      />
      <StoreRow
        title="App Store"
        check={appStore()?.last_check}
        connected={Boolean(appStore())}
        canConnect={keyChoices().length > 0}
        details={[appStore()?.key.name, appStore()?.bundle_id]
          .filter(Boolean)
          .join(' · ')}
        actions={menu('appStore')}
        onConnect={() => open('appStore')}
      />
      <StoreRow
        title="Google Play"
        check={play()?.last_check}
        connected={Boolean(play())}
        canConnect={secretChoices().length > 0}
        details={[play()?.package_name, play()?.service_account_secret]
          .filter(Boolean)
          .join(' · ')}
        actions={menu('play')}
        onConnect={() => open('play')}
      />
      <Sheet
        open={storeSheet.isOpen()}
        title={storeDraft()?.store === 'appStore' ? 'App Store' : 'Google Play'}
        verb="Save"
        pending={saving()}
        error={storeSheet.error(
          storeDraft()?.store === 'appStore'
            ? props.actions.setAppStore
            : props.actions.setPlay,
          'Could not save the connection',
        )}
        onClose={storeSheet.close}
        onDone={() => void save()}
      >
        <Show
          when={storeDraft()?.store === 'appStore'}
          fallback={
            <>
              <Field
                kind="select"
                label="Service account secret"
                value={storeDraft()?.secret ?? ''}
                options={secretChoices()}
                onChange={storeSheet.field('secret')}
              />
              <Field
                kind="code"
                label="Package"
                value={storeDraft()?.appId ?? ''}
                placeholder="com.example.app"
                onChange={storeSheet.field('appId')}
              />
            </>
          }
        >
          <Field
            kind="select"
            label="Key"
            value={storeDraft()?.keyId ?? ''}
            options={keyChoices()}
            onChange={storeSheet.field('keyId')}
          />
          <Field
            kind="code"
            label="Bundle ID"
            value={storeDraft()?.appId ?? ''}
            placeholder="com.example.app"
            onChange={storeSheet.field('appId')}
          />
        </Show>
      </Sheet>
    </Section>
  )
}

function Access(props: { project: Project; actions: Actions }) {
  const runner = useActionRunner()
  const path = () => ({ project_id: props.project.id })
  const asked = useQuery(() =>
    scoped(listProjectMembersOptions({ client: client(), path: path() })),
  )
  const memberSheet = useSheetDraft<{ person: string; role: ProjectRole }>(
    props.actions.addMember,
  )
  const others = useQuery(() =>
    when(
      scoped(
        listProjectMemberCandidatesOptions({ client: client(), path: path() }),
      ),
      memberSheet.isOpen(),
    ),
  )
  const members = () => answer(asked)?.members ?? []
  const candidates = createMemo(() =>
    others.isSuccess ? others.data.candidates : [],
  )
  const choices = createMemo(() =>
    candidates().map((candidate) => ({
      id: candidate.id,
      title: candidate.display_name ?? candidate.email,
    })),
  )
  const picked = () => memberSheet.draft()?.person || choices()[0]?.id || ''
  const roles = () =>
    rolesFor(candidates().find((candidate) => candidate.id === picked())?.role)
  const pickedRole = () => {
    const chosen = memberSheet.draft()?.role ?? 'developer'
    return (
      roles().find((each) => each.id === chosen)?.id ?? roles()[0]?.id ?? chosen
    )
  }
  const name = (member: ProjectMember) =>
    member.user_display_name ?? member.user_email

  const add = async () => {
    if (!picked()) return
    try {
      await props.actions.addMember.mutate({
        user_id: picked(),
        role: pickedRole(),
      })
      memberSheet.close()
    } catch {
      // The sheet stays open and says so.
    }
  }
  const change = (member: ProjectMember, next: ProjectRole) =>
    runner.run(
      () =>
        props.actions.changeMember.mutate({
          userId: member.user_id,
          role: next,
        }),
      {
        done: `${name(member)} is a ${roleTitle(next).toLowerCase()}`,
        failed: `Could not change ${name(member)}`,
      },
    )
  const remove = (member: ProjectMember) =>
    runner.confirmAndRun(
      {
        title: `Remove ${name(member)}?`,
        consequence: `They lose access to ${props.project.name}.`,
        verb: 'Remove',
      },
      () => props.actions.removeMember.mutate(member.user_id),
      { failed: `Could not remove ${name(member)}` },
    )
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
      action={{
        verb: 'Add person',
        onAct: () => memberSheet.open({ person: '', role: 'developer' }),
      }}
    >
      <For each={members()} keyed={(member) => member.user_id}>
        {(member) => (
          <Row title={name(member())} meta={roleTitle(member().role)}>
            <Menu label={`${name(member())} actions`} items={menu(member())} />
          </Row>
        )}
      </For>
      <Sheet
        open={memberSheet.isOpen()}
        title={`Add to ${props.project.name}`}
        verb="Add"
        pending={props.actions.addMember.isPending}
        error={memberSheet.error(props.actions.addMember, 'Could not add them')}
        onClose={memberSheet.close}
        onDone={() => void add()}
      >
        <Field
          kind="select"
          label="Person"
          value={picked()}
          options={choices()}
          onChange={memberSheet.field('person')}
        />
        <Field
          kind="select"
          label="Role"
          value={pickedRole()}
          options={roles()}
          onChange={(next) => {
            const matched = APP_ROLES.find((each) => each.id === next)
            if (matched) memberSheet.patch({ role: matched.id })
          }}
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
