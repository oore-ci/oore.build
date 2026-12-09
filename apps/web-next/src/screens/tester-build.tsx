// A build as a tester opens it: what is new in it, and its apps, ready to
// put on the phone in hand.
import type {
  Artifact,
  BuildDetailResponse,
  DeviceRegistration,
} from '@oore/client/models'
import { listArtifactsOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import { downloadAddress, installAddress } from '../data/build-actions'
import { isGoing, verdict } from '../data/builds'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { fileSize } from '../data/files'
import { installDevice } from '../data/installs'
import { refusal } from '../data/refusal'
import {
  appRows,
  EMBEDDED_BROWSER,
  mayRegister,
  registering,
  releaseTitle,
} from '../data/tester-build'
import { nowSeconds, thisSecond } from '../data/time'
import {
  useRegistration,
  useReleaseNotes,
  useStartRegistration,
} from '../data/use-tester-build'
import {
  Button,
  Empty,
  Mono,
  Page,
  Qr,
  Row,
  Section,
  useOverlays,
  type Fact,
} from '../kit'

/** Follows a registration that was started, and says where it stands. */
function Registering(props: { started: DeviceRegistration }) {
  const followed = useRegistration(() => props.started.id)
  const now = () =>
    registering(
      (followed.isSuccess ? followed.data : undefined) ?? props.started,
    )
  return (
    <Row
      state={now().waiting ? 'run' : 'none'}
      title="This iPhone"
      meta={now().line}
    >
      <Show when={now().profile}>
        {(profile) => <Button href={profile()}>Get the profile</Button>}
      </Show>
    </Row>
  )
}

function ThisIphone(props: { pipelineId: string }) {
  const overlays = useOverlays()
  const start = useStartRegistration(() => props.pipelineId)
  const [started, setStarted] = createSignal<DeviceRegistration>()
  const register = async () => {
    try {
      setStarted(await start.mutate())
    } catch (cause) {
      overlays.notify(refusal(cause, 'Could not register this iPhone'))
    }
  }
  return (
    <Show
      when={started()}
      fallback={
        <Row title="This iPhone" meta={registering(undefined).line}>
          <Button pending={start.isPending} onClick={() => void register()}>
            Register
          </Button>
        </Row>
      }
    >
      {(registration) => <Registering started={registration()} />}
    </Show>
  )
}

export function TesterBuild(props: { detail: BuildDetailResponse }) {
  const overlays = useOverlays()
  const build = () => props.detail.build
  const device = installDevice(navigator.userAgent)
  const going = createMemo(() => isGoing(build()))
  const listed = useQuery(() =>
    spared(
      scoped(
        listArtifactsOptions({
          client: client(),
          path: { build_id: build().id },
        }),
      ),
    ),
  )
  const notes = useReleaseNotes(
    () => build().project_id,
    () => build().version_name,
  )
  const rows = () =>
    appRows(answer(listed)?.artifacts ?? [], device, nowSeconds())
  const open = async (file: Artifact, how: 'install' | 'download') => {
    try {
      location.assign(
        await (how === 'install'
          ? installAddress(file.id)
          : downloadAddress(file.id)),
      )
    } catch {
      overlays.notify(`Could not ${how} ${file.name}`)
    }
  }
  const state = () =>
    device === 'webview' && rows().some((row) => row.act === 'install')
      ? { is: 'need' as const, text: EMBEDDED_BROWSER }
      : verdict(
          build(),
          [],
          props.detail.queue,
          going() ? thisSecond() : nowSeconds(),
        )
  const facts = (): Array<Fact> =>
    [
      { label: 'Change', value: build().commit_title },
      {
        label: 'Branch',
        value: build().branch ? <Mono>{build().branch}</Mono> : undefined,
      },
      { label: 'By', value: build().commit_author },
    ].flatMap((fact) =>
      fact.value ? [{ label: fact.label, value: fact.value }] : [],
    )
  const said = () => answer(notes)?.text.trim() || build().changelog?.trim()

  return (
    <Page title={releaseTitle(build())} state={state()} facts={facts()}>
      <Show when={said()}>
        {(text) => (
          <Section title="What is new">
            <Row
              wrap
              title={build().version_name ?? `#${build().build_number}`}
              meta={text()}
            />
          </Section>
        )}
      </Show>
      <Show
        when={rows().length > 0}
        fallback={
          <Show when={listed.isSuccess && !going()}>
            <Empty title="This build has nothing to install" />
          </Show>
        }
      >
        <Section title="Install">
          <For each={rows()} keyed={(row) => row.file.id}>
            {(row) => (
              <Row
                title={row().title}
                meta={
                  row().file.file_size
                    ? fileSize(row().file.file_size ?? 0)
                    : ''
                }
              >
                <Show when={row().act} fallback={row().why}>
                  {(how) => (
                    <Button
                      primary={how() === 'install'}
                      onClick={() => void open(row().file, how())}
                    >
                      {how() === 'install' ? 'Install' : 'Download'}
                    </Button>
                  )}
                </Show>
              </Row>
            )}
          </For>
          <Show when={mayRegister(rows(), device)}>
            <ThisIphone pipelineId={build().pipeline_id} />
          </Show>
          <Show when={device === 'other'}>
            <Row title="Open on your phone">
              <Qr value={location.href} label="Opens this page on a phone" />
            </Row>
          </Show>
        </Section>
      </Show>
    </Page>
  )
}
