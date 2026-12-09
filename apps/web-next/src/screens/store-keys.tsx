// Secrets every app can read, and the keys Oore signs in to the stores with.
import type { AppStoreConnectKeySummary } from '@oore/client/models'
import {
  listAppStoreConnectKeysOptions,
  listInstanceSecretsOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { refusal } from '../data/refusal'
import { useStoreKeyActions } from '../data/store-key-actions'
import {
  editKey,
  inUse,
  keyError,
  keyLine,
  newKey,
  PLAY_SECRET,
  STORES,
  type KeyEdit,
} from '../data/store-keys'
import { ago, nowSeconds } from '../data/time'
import { Field, Menu, Page, Row, Section, Sheet, useOverlays } from '../kit'
import { Secrets } from './secrets'

export default function StoreKeys() {
  const overlays = useOverlays()
  const actions = useStoreKeyActions()
  const listed = useQuery(() =>
    scoped(listAppStoreConnectKeysOptions({ client: client() })),
  )
  const secrets = useQuery(() =>
    spared(scoped(listInstanceSecretsOptions({ client: client() }))),
  )
  const play = () =>
    answer(secrets)?.secrets.find((secret) => secret.name === PLAY_SECRET)
  const [edit, setEdit] = createSignal<KeyEdit>()
  const [missing, setMissing] = createSignal<string>()
  const change = (next: Partial<KeyEdit>) => {
    setMissing(undefined)
    setEdit((now) => (now ? { ...now, ...next } : now))
  }
  const open = (next: KeyEdit) => {
    actions.save.reset()
    setMissing(undefined)
    setEdit(next)
  }
  /** Google Play holds one key, so a second one is not offered. */
  const stores = () =>
    play() ? STORES.filter((store) => store.id !== 'google_play') : STORES
  const apple = () => edit()?.store !== 'google_play'
  const replacing = () => !apple() && play() !== undefined

  const sheetTitle = () => {
    if (replacing()) return 'Replace service account'
    return edit()?.id ? 'Edit key' : 'Add key'
  }

  const save = async () => {
    const now = edit()
    if (!now) return
    const stops = keyError(now, now.files.length)
    setMissing(stops)
    if (stops) return
    try {
      await actions.save.mutate({ edit: now, playStored: play() !== undefined })
      setEdit(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = async (key: AppStoreConnectKeySummary) => {
    const used = inUse(key)
    if (used) {
      overlays.notify(used)
      return
    }
    const yes = await overlays.confirm({
      title: `Delete ${key.name}?`,
      consequence: 'No pipeline signs with it.',
      verb: 'Delete key',
    })
    if (!yes) return
    try {
      await actions.remove.mutate(key.id)
    } catch (cause) {
      overlays.notify(refusal(cause, `Could not delete ${key.name}`))
    }
  }

  return (
    <Page title="Secrets and keys">
      <Secrets scope="instance" except={PLAY_SECRET} />
      <Section
        title="Store keys"
        action={{ verb: 'Add key', onAct: () => open(newKey('app_store')) }}
      >
        <For each={listed.data?.keys ?? []} keyed={(key) => key.id}>
          {(key) => (
            <Row title={key().name} meta={keyLine(key())}>
              App Store Connect
              <Menu
                label={`${key().name} actions`}
                items={[
                  { title: 'Edit', onAct: () => open(editKey(key())) },
                  { title: 'Delete', onAct: () => void remove(key()) },
                ]}
              />
            </Row>
          )}
        </For>
        <Show when={play()}>
          {(secret) => (
            <Row
              title="Service account"
              meta={`Changed ${ago(nowSeconds() - secret().updated_at)}`}
            >
              Google Play
              <Menu
                label="Service account actions"
                items={[
                  {
                    title: 'Replace',
                    onAct: () => open(newKey('google_play')),
                  },
                ]}
              />
            </Row>
          )}
        </Show>
      </Section>
      <Sheet
        open={edit() !== undefined}
        title={sheetTitle()}
        verb="Save"
        pending={actions.save.isPending}
        error={
          missing() ??
          (actions.save.isError
            ? refusal(actions.save.error, 'Could not save the key')
            : undefined)
        }
        onClose={() => setEdit(undefined)}
        onDone={() => void save()}
      >
        <Show when={!edit()?.id && stores().length > 1 && !replacing()}>
          <Field
            kind="select"
            label="Store"
            value={edit()?.store ?? 'app_store'}
            options={stores()}
            onChange={(store) => change({ store, files: [] })}
          />
        </Show>
        <Show when={apple()}>
          <Field
            kind="text"
            label="Name"
            value={edit()?.name ?? ''}
            onChange={(name) => change({ name })}
          />
          <Field
            kind="code"
            label="Key ID"
            value={edit()?.keyId ?? ''}
            onChange={(keyId) => change({ keyId })}
          />
          <Field
            kind="code"
            label="Issuer ID"
            value={edit()?.issuerId ?? ''}
            onChange={(issuerId) => change({ issuerId })}
          />
        </Show>
        <Field
          kind="file"
          label={apple() ? 'Private key' : 'Service account'}
          accept={apple() ? '.p8' : '.json'}
          value={edit()?.files ?? []}
          onChange={(files) => change({ files })}
        />
      </Sheet>
    </Page>
  )
}
