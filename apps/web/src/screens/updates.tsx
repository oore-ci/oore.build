// Settings, Updates: what Oore runs, what is out, and the one button that
// brings the backend and the web app to the same release.
import { createMemo, createSignal, For, Show } from 'solid-js'
import {
  startBackendUpdate,
  startWebUpdate,
  updateOore,
} from '../data/update-requests'
import {
  frontendBehindBackend,
  normalizeVersion,
  planCoordinatedUpdate,
  releaseIsOffered,
} from '../data/update-plan'
import {
  busy,
  changes,
  checkLine,
  fixCommand,
  standing,
  stepLine,
  upToDate,
  versionLine,
  type Health,
  type UpdateStep,
} from '../data/updates'
import { askRunningAgain, useReleases, useRunning } from '../data/use-updates'
import {
  Button,
  Copy,
  Mono,
  Page,
  Row,
  Section,
  useOverlays,
  type StateName,
} from '../kit'

export default function Updates() {
  const running = useRunning()
  // Nothing until both halves have said what they run, or could not.
  const said = () =>
    running.web.data === undefined || running.backend.data === undefined
      ? undefined
      : {
          web: running.web.data ?? undefined,
          backend: running.backend.data ?? undefined,
        }
  return (
    <Show when={said()}>
      {(now) => <UpdatesPage web={now().web} backend={now().backend} />}
    </Show>
  )
}

function UpdatesPage(props: {
  web: Health | undefined
  backend: Health | undefined
}) {
  const overlays = useOverlays()
  const asked = useReleases({
    web: () => props.web,
    backend: () => props.backend,
  })
  // The page shows at once; each answer joins it when it lands.
  const webRelease = () =>
    (asked.web.isSuccess ? asked.web.data : undefined) ?? undefined
  const backendRelease = () =>
    (asked.backend.isSuccess ? asked.backend.data : undefined) ?? undefined
  const status = () =>
    (asked.status.isSuccess ? asked.status.data : undefined) ?? undefined
  const preflight = () =>
    (asked.preflight.isSuccess ? asked.preflight.data : undefined) ?? undefined

  const webOffered = () => releaseIsOffered(webRelease(), props.web)
  const backendOffered = () => releaseIsOffered(backendRelease(), props.backend)
  const behind = () => frontendBehindBackend(props.web, props.backend)
  const blocking = () => standing(preflight()?.checks)
  const plan = createMemo(() => {
    const failing = blocking().find((check) => check.status === 'fail')
    return planCoordinatedUpdate({
      frontend: webRelease(),
      backend: backendRelease(),
      frontendOffered: webOffered(),
      backendOffered: backendOffered(),
      backendManaged: preflight()?.ready ?? status()?.managed_service === true,
      backendUnavailableReason: failing
        ? `The check "${failing.label}" failed`
        : undefined,
    })
  })

  const [step, setStep] = createSignal<{ step: UpdateStep; target: string }>()
  const [stopped, setStopped] = createSignal<string>()
  const [starting, setStarting] = createSignal<'web' | 'backend'>()

  // The answers are asked again before the page says how it went: a line
  // that changes while they are still on their way would be held back.
  const settle = async (failure: string | undefined) => {
    await askRunningAgain()
    setStep(undefined)
    setStarting(undefined)
    setStopped(failure)
  }

  const update = async () => {
    const now = plan()
    if (now.kind !== 'ready') return
    setStopped(undefined)
    try {
      const landed = await updateOore(
        now,
        {
          version: webRelease()?.version ?? props.web?.version ?? '',
          channel: props.backend?.channel,
        },
        (next, target) => setStep({ step: next, target }),
      )
      if (step()?.step === 'reloading') return
      await settle(undefined)
      overlays.notify(`Oore now runs ${landed}`)
    } catch (cause) {
      await settle(
        cause instanceof Error ? cause.message : 'The update stopped',
      )
    }
  }

  /** One half on its own, where the two cannot be updated together. */
  const start = async (half: 'web' | 'backend') => {
    setStarting(half)
    setStopped(undefined)
    try {
      if (half === 'backend') await startBackendUpdate()
      else {
        // A web app left behind catches up to the backend, not past it.
        await startWebUpdate(
          props.backend?.channel,
          behind() ? normalizeVersion(props.backend?.version) : undefined,
        )
      }
      await settle(undefined)
    } catch (cause) {
      await settle(cause instanceof Error ? cause.message : 'Could not start')
    }
  }

  const ok: StateName = 'ok'
  const bad: StateName = 'bad'
  const need: StateName = 'need'
  const run: StateName = 'run'
  const line = () => {
    const at = step()
    if (at) return { is: run, text: stepLine(at.step, at.target) }
    const said = stopped()
    if (said) return { is: bad, text: said }
    if (status()?.phase === 'failed') {
      return { is: bad, text: status()?.error || 'The backend update failed' }
    }
    const web = webRelease()
    if (web?.phase === 'failed') {
      return {
        is: bad,
        text: web.error || 'The web app update failed',
        meta: web.log_path ?? undefined,
      }
    }
    if (busy(status()?.phase))
      return { is: run, text: 'The backend is updating' }
    if (busy(web?.phase)) return { is: run, text: 'The web app is updating' }
    const now = plan()
    if (now.kind === 'ready') return { is: need, text: `${now.target} is out` }
    if (upToDate(now)) return { is: ok, text: now.reason }
    return webOffered() || backendOffered() || behind()
      ? { is: need, text: now.reason }
      : undefined
  }
  const together = () => plan().kind === 'ready'
  const webAlone = () =>
    !together() &&
    (webOffered() || behind()) &&
    webRelease()?.managed_service === true &&
    !busy(webRelease()?.phase)
  const backendAlone = () =>
    !together() &&
    backendOffered() &&
    (preflight()?.ready ?? status()?.managed_service === true) &&
    !busy(status()?.phase)
  // Whichever check saw further back tells more of what changed.
  const told = () => {
    const [web, backend] = [webRelease(), backendRelease()]
    return (web?.releases?.length ?? 0) > (backend?.releases?.length ?? 0)
      ? web
      : (backend ?? web)
  }
  const diffs = createMemo(() => changes(told()))

  return (
    <Page
      title="Updates"
      state={line()}
      action={
        together() || step()
          ? {
              verb: 'Update Oore',
              pending: step() !== undefined,
              onAct: () => void update(),
            }
          : undefined
      }
    >
      <Section title="Running">
        <Show when={versionLine(props.web)}>
          {(version) => (
            <Row title="Web app">
              <Mono>{version()}</Mono>
              <Show when={webAlone()}>
                <Button
                  pending={starting() === 'web'}
                  onClick={() => void start('web')}
                >
                  Update
                </Button>
              </Show>
            </Row>
          )}
        </Show>
        <Show when={versionLine(props.backend)}>
          {(version) => (
            <Row title="Backend">
              <Mono>{version()}</Mono>
              <Show when={backendAlone()}>
                <Button
                  pending={starting() === 'backend'}
                  onClick={() => void start('backend')}
                >
                  Update
                </Button>
              </Show>
            </Row>
          )}
        </Show>
      </Section>
      <Show when={blocking().length > 0}>
        <Section title="Before the backend can update">
          <For each={blocking()} keyed={(check) => check.id}>
            {(check) => (
              <Row
                state={check().status === 'fail' ? 'bad' : 'need'}
                title={check().label}
                meta={checkLine(check())}
              >
                <Show when={fixCommand(check())}>
                  {(command) => <Copy value={command()} label="Command" />}
                </Show>
              </Row>
            )}
          </For>
        </Section>
      </Show>
      <Show when={diffs().length > 0}>
        <Section
          title="What changes"
          action={
            told()?.changelog_url
              ? { verb: 'All changes', href: told()?.changelog_url }
              : undefined
          }
        >
          <For each={diffs()} keyed={(change) => change.id}>
            {(change) => (
              <Row title={change().text} href={change().href}>
                <Mono>{change().version}</Mono>
              </Row>
            )}
          </For>
        </Section>
      </Show>
    </Page>
  )
}
