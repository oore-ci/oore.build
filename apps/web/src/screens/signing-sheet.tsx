// Add a certificate or keystore to an app's signing library, or replace
// the files of one that is there.
import type {
  Project,
  SigningIdentity,
  SigningIdentityKind,
} from '@oore/client/models'
import { createEffect, createSignal, Show } from 'solid-js'
import { complete, SIGNING_KINDS, type IdentityUpload } from '../data/signing'
import { useSigningActions } from '../data/signing-actions'
import { refusal } from '../data/refusal'
import { Field, Sheet, useOverlays } from '../kit'

export function SigningSheet(props: {
  open: boolean
  project: Project
  /** The identity whose files are being replaced. Absent when adding. */
  replaces: SigningIdentity | undefined
  onClose: () => void
}) {
  const overlays = useOverlays()
  const actions = useSigningActions(() => props.project.id)
  createEffect(
    () => props.open,
    (open) => {
      if (open) actions.save.reset()
    },
  )
  const [pickedKind, setPickedKind] =
    createSignal<SigningIdentityKind>('ios_distribution')
  const [typedName, setTypedName] = createSignal<string>()
  const [file, setFile] = createSignal<File>()
  const [password, setPassword] = createSignal('')
  const [profiles, setProfiles] = createSignal<Array<File>>([])
  const [keyAlias, setKeyAlias] = createSignal('')
  const [keyPassword, setKeyPassword] = createSignal('')

  const picked = () => {
    const one = file()
    return one ? [one] : []
  }
  const kind = () => props.replaces?.kind ?? pickedKind()
  const name = () => typedName() ?? props.replaces?.name ?? ''
  const upload = (): IdentityUpload => ({
    kind: kind(),
    name: name(),
    file: file(),
    password: password(),
    profiles: profiles(),
    keyAlias: keyAlias() || (props.replaces?.key_alias ?? ''),
    keyPassword: keyPassword(),
  })
  const close = () => {
    setTypedName(undefined)
    setFile(undefined)
    setPassword('')
    setProfiles([])
    setKeyAlias('')
    setKeyPassword('')
    props.onClose()
  }
  const save = async () => {
    if (!complete(upload())) return
    try {
      await actions.save.mutate({
        upload: upload(),
        replaces: props.replaces?.id,
      })
      overlays.notify(`Saved ${name().trim()}`)
      close()
    } catch {
      // The sheet stays open and says so.
    }
  }

  return (
    <Sheet
      open={props.open}
      title={props.replaces ? `Replace ${props.replaces.name}` : 'Add signing'}
      verb="Save"
      pending={actions.save.isPending}
      error={
        actions.save.isError
          ? refusal(actions.save.error, 'Could not save the files')
          : undefined
      }
      onClose={close}
      onDone={() => void save()}
    >
      <Show when={!props.replaces}>
        <Field
          kind="select"
          label="Kind"
          value={kind()}
          options={SIGNING_KINDS}
          onChange={(next) =>
            setPickedKind(
              SIGNING_KINDS.find((each) => each.id === next)?.id ?? kind(),
            )
          }
        />
      </Show>
      <Field kind="text" label="Name" value={name()} onChange={setTypedName} />
      <Show
        when={kind() === 'ios_distribution'}
        fallback={
          <>
            <Field
              kind="file"
              label="Keystore"
              accept=".jks,.keystore"
              value={picked()}
              onChange={(files) => setFile(files[0])}
            />
            <Field
              kind="secret"
              label="Keystore password"
              value={password()}
              onChange={setPassword}
            />
            <Field
              kind="code"
              label="Key alias"
              value={upload().keyAlias}
              onChange={setKeyAlias}
            />
            <Field
              kind="secret"
              label="Key password"
              value={keyPassword()}
              onChange={setKeyPassword}
            />
          </>
        }
      >
        <Field
          kind="file"
          label="Certificate"
          accept=".p12"
          value={picked()}
          onChange={(files) => setFile(files[0])}
        />
        <Field
          kind="secret"
          label="Certificate password"
          value={password()}
          onChange={setPassword}
        />
        <Field
          kind="file"
          label="Profiles"
          accept=".mobileprovision"
          many
          value={profiles()}
          onChange={setProfiles}
        />
      </Show>
    </Sheet>
  )
}
