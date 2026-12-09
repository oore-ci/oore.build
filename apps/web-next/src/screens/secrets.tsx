// The secrets of the instance, an app or one pipeline: add, replace, delete.
import { createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { useSecrets, type SecretScope } from '../data/secret-actions'
import { ago, nowSeconds } from '../data/time'
import { refusal } from '../data/refusal'
import { Field, Menu, Mono, Row, Section, Sheet, useOverlays } from '../kit'

export function Secrets(props: {
  scope: SecretScope
  /** A secret another section of the page already shows. */
  except?: string
}) {
  const overlays = useOverlays()
  const actions = useSecrets(() => props.scope)
  const secrets = () =>
    (answer(actions.listed)?.secrets ?? []).filter(
      (secret) => secret.name !== props.except,
    )
  /** The secret being replaced, or '' while a new one is typed. */
  const [editing, setEditing] = createSignal<string>()
  const [name, setName] = createSignal('')
  const [value, setValue] = createSignal('')
  const open = (secret: string) => {
    setName(secret)
    setValue('')
    setEditing(secret)
  }
  const save = async () => {
    try {
      const replaced = editing()
      if (replaced) {
        await actions.replace.mutate({
          name: replaced,
          value: value(),
        })
      } else {
        await actions.add.mutate({
          name: name().trim(),
          value: value(),
        })
      }
      setEditing(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const remove = async (secret: string) => {
    const yes = await overlays.confirm({
      title: `Delete ${secret}?`,
      consequence: 'Builds that read it fail until it is added again.',
      verb: 'Delete secret',
    })
    if (!yes) return
    try {
      await actions.remove.mutate(secret)
    } catch {
      overlays.notify(`Could not delete ${secret}`)
    }
  }
  const refused = () => {
    const asked = editing() ? actions.replace : actions.add
    return asked.isError
      ? refusal(asked.error, 'Could not save the secret')
      : undefined
  }

  return (
    <Section
      title="Secrets"
      action={{ verb: 'Add secret', onAct: () => open('') }}
    >
      <For each={secrets()} keyed={(secret) => secret.name}>
        {(secret) => (
          <Row
            title={<Mono>{secret().name}</Mono>}
            meta={`Changed ${ago(nowSeconds() - secret().updated_at)}`}
          >
            <Menu
              label={`${secret().name} actions`}
              items={[
                { title: 'Replace', onAct: () => open(secret().name) },
                { title: 'Delete', onAct: () => void remove(secret().name) },
              ]}
            />
          </Row>
        )}
      </For>
      <Sheet
        open={editing() !== undefined}
        title={editing() ? `Replace ${editing()}` : 'Add secret'}
        verb="Save"
        pending={actions.add.isPending || actions.replace.isPending}
        error={refused()}
        onClose={() => setEditing(undefined)}
        onDone={() => void save()}
      >
        <Show when={!editing()}>
          <Field kind="code" label="Name" value={name()} onChange={setName} />
        </Show>
        <Field
          kind="secret"
          label="Value"
          value={value()}
          onChange={setValue}
        />
      </Sheet>
    </Section>
  )
}
