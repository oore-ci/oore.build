// Where build files are kept, and when old builds are cleared.
import type {
  ArtifactStorageSettings,
  RetentionPolicy,
} from '@oore/client/models'
import {
  getArtifactStorageSettingsOptions,
  getRetentionLastCleanupOptions,
  getRetentionPolicyOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, Show } from 'solid-js'
import { answer } from '../data/answer'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { refusal } from '../data/refusal'
import {
  INTERVALS,
  KEPT,
  lastRun,
  PROVIDERS,
  storageEdit,
  TARGETS,
  unsaved,
  usesBucket,
  type StorageEdit,
} from '../data/storage'
import { useSaveStorage } from '../data/storage-actions'
import { nowSeconds } from '../data/time'
import { Field, Page, Section, useOverlays } from '../kit'

function StoragePage(props: {
  settings: ArtifactStorageSettings
  policy: RetentionPolicy
}) {
  const overlays = useOverlays()
  const save = useSaveStorage()
  const cleaned = useQuery(() =>
    spared(scoped(getRetentionLastCleanupOptions({ client: client() }))),
  )
  const before = createMemo(() => storageEdit(props.settings, props.policy))
  const [typed, setTyped] = createSignal<StorageEdit>()
  const now = () => typed() ?? before()
  const set = <Key extends keyof StorageEdit>(key: Key) => {
    return (value: StorageEdit[Key]) => setTyped({ ...now(), [key]: value })
  }
  const changes = () => {
    const count = unsaved(before(), now())
    return count.location + count.cleanup
  }
  const send = async () => {
    try {
      await save.mutate({ before: before(), now: now() })
      setTyped(undefined)
      overlays.notify('Saved')
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not save'))
    }
  }

  return (
    <Page
      title="Storage"
      unsaved={{
        count: changes(),
        pending: save.isPending,
        onDiscard: () => setTyped(undefined),
        onSave: () => void send(),
      }}
    >
      <Section title="Location">
        <Field
          kind="select"
          label="Keep files in"
          value={now().provider}
          options={PROVIDERS}
          onChange={(next) => {
            const picked = PROVIDERS.find((each) => each.id === next)
            if (picked) set('provider')(picked.id)
          }}
        />
        <Show when={now().provider === 'local'}>
          <Field
            kind="code"
            label="Folder"
            value={now().folder}
            onChange={set('folder')}
          />
        </Show>
        <Show when={usesBucket(now().provider)}>
          <Field
            kind="code"
            label="Bucket"
            value={now().bucket}
            onChange={set('bucket')}
          />
          <Field
            kind="code"
            label="Region"
            value={now().region}
            onChange={set('region')}
          />
          <Field
            kind="code"
            label="Endpoint"
            value={now().endpoint}
            onChange={set('endpoint')}
          />
          <Field
            kind="secret"
            label="Access key ID"
            stored={props.settings.has_access_key_id}
            value={now().accessKey}
            onChange={set('accessKey')}
          />
          <Field
            kind="secret"
            label="Secret access key"
            stored={props.settings.has_secret_access_key}
            value={now().secretKey}
            onChange={set('secretKey')}
          />
        </Show>
      </Section>
      <Section
        title="Cleanup"
        aside={lastRun(answer(cleaned)?.last_cleanup, nowSeconds())}
      >
        <Field
          kind="toggle"
          label="Clean up automatically"
          value={now().cleans}
          onChange={set('cleans')}
        />
        <Show when={now().cleans}>
          <Field
            kind="number"
            label="Delete builds older than"
            unit="days"
            none="No limit"
            value={now().maxAgeDays}
            onChange={set('maxAgeDays')}
          />
          <Field
            kind="number"
            label="Builds kept per app"
            none="No limit"
            value={now().maxBuilds}
            onChange={set('maxBuilds')}
          />
          <Field
            kind="number"
            label="Storage kept per app"
            unit="MB"
            none="No limit"
            value={now().maxSizeMb}
            onChange={set('maxSizeMb')}
          />
          <Field
            kind="select"
            label="Delete"
            value={now().target}
            options={TARGETS}
            onChange={(next) => {
              const picked = TARGETS.find((each) => each.id === next)
              if (picked) set('target')(picked.id)
            }}
          />
          <Field
            kind="select"
            label="Run every"
            value={now().every}
            options={INTERVALS}
            onChange={set('every')}
          />
          <Field
            kind="checks"
            label="Never delete"
            value={now().keeps}
            options={KEPT}
            onChange={(next) => set('keeps')([...next].sort())}
          />
          <Field
            kind="toggle"
            label="Report only, delete nothing"
            value={now().reportOnly}
            onChange={set('reportOnly')}
          />
        </Show>
      </Section>
    </Page>
  )
}

export default function Storage() {
  const location = useQuery(() =>
    scoped(getArtifactStorageSettingsOptions({ client: client() })),
  )
  const cleanup = useQuery(() =>
    scoped(getRetentionPolicyOptions({ client: client() })),
  )
  return (
    <Show when={location.data}>
      {(found) => (
        <Show when={cleanup.data}>
          {(policy) => (
            <StoragePage settings={found().settings} policy={policy().policy} />
          )}
        </Show>
      )}
    </Show>
  )
}
