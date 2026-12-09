// A pipeline's setup, a row each: its file, what starts it, how it signs
// and where it publishes. People who can edit the pipeline change the last
// four from here.
import type { Pipeline, Project } from '@oore/client/models'
import {
  getPipelineAndroidSigningOptions,
  getPipelineAppStorePublishOptions,
  getPipelineGooglePlayPublishOptions,
  getPipelineIosSigningOptions,
  getProjectStoresOptions,
  listPipelineSecretsOptions,
  listSigningIdentitiesOptions,
} from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { createSignal, Match, Show, Switch } from 'solid-js'
import { answer } from '../data/answer'
import {
  type AppleSigning,
  appleKey,
  appleSigningOf,
  appleSigningRequest,
  DISTRIBUTIONS,
} from '../data/apple-signing'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { usePipelineActions } from '../data/pipeline-actions'
import {
  androidSigningLine,
  appStoreLine,
  iosSigningLine,
  playLine,
  type SetupLine,
} from '../data/pipeline-setup'
import { ownBuild, sendsEvents, triggers } from '../data/pipelines'
import { nowSeconds } from '../data/time'
import { refusal } from '../data/refusal'
import { Button, Field, Mono, Row, Section, Sheet, useOverlays } from '../kit'
import { PipelineBuilds } from './pipeline-builds'

type Part = 'android' | 'appStore' | 'ios' | 'play'

const TITLES = {
  ios: 'iOS signing',
  android: 'Android signing',
  appStore: 'App Store',
  play: 'Google Play',
} satisfies Record<Part, string>

/** One part of the setup. A part that is off is a row only for editors. */
function SetupRow(props: {
  title: string
  line: SetupLine | undefined
  /** Left out until the daemon has answered for this part. */
  known: boolean
  /** Opens the sheet that changes it. Absent for people who cannot. */
  onChange: (() => void) | undefined
}) {
  return (
    <Show when={props.known && (props.onChange || props.line)}>
      <Row
        state={props.line?.bad ? 'bad' : undefined}
        title={props.title}
        meta={props.line?.text ?? 'Off'}
      >
        <Show when={props.onChange}>
          {(change) => <Button onClick={() => change()()}>Change</Button>}
        </Show>
      </Row>
    </Show>
  )
}

/** Stands for "this part is switched off". */
const OFF = ''
/** Stands for signing Oore does not hold in the app's library. */
const AS_IS = 'as-is'
/** Stands for a certificate and profiles Oore gets from App Store Connect. */
const FROM_APPLE = 'apple'

export function PipelineSetup(props: {
  pipeline: Pipeline
  project: Project
  edits: boolean
}) {
  const overlays = useOverlays()
  const path = () => ({ pipeline_id: props.pipeline.id })
  const actions = usePipelineActions(() => props.pipeline.id)
  const builds = (platform: 'android' | 'ios') =>
    props.pipeline.execution_config.platforms.includes(platform)
  /** A part of the setup, asked for only when the pipeline builds for it. */
  const part = <Options extends { enabled?: boolean }>(
    options: Options,
    wanted: boolean,
  ) => ({ ...options, enabled: options.enabled !== false && wanted })

  const ios = useQuery(() =>
    part(
      spared(
        scoped(
          getPipelineIosSigningOptions({ client: client(), path: path() }),
        ),
      ),
      builds('ios'),
    ),
  )
  const android = useQuery(() =>
    part(
      spared(
        scoped(
          getPipelineAndroidSigningOptions({ client: client(), path: path() }),
        ),
      ),
      builds('android'),
    ),
  )
  const appStore = useQuery(() =>
    part(
      spared(
        scoped(
          getPipelineAppStorePublishOptions({ client: client(), path: path() }),
        ),
      ),
      builds('ios'),
    ),
  )
  const play = useQuery(() =>
    part(
      spared(
        scoped(
          getPipelineGooglePlayPublishOptions({
            client: client(),
            path: path(),
          }),
        ),
      ),
      builds('android'),
    ),
  )
  const secrets = useQuery(() =>
    spared(
      scoped(listPipelineSecretsOptions({ client: client(), path: path() })),
    ),
  )
  const library = useQuery(() =>
    part(
      spared(
        scoped(
          listSigningIdentitiesOptions({
            client: client(),
            path: { project_id: props.project.id },
          }),
        ),
      ),
      props.edits,
    ),
  )
  const stores = useQuery(() =>
    part(
      spared(
        scoped(
          getProjectStoresOptions({
            client: client(),
            path: { project_id: props.project.id },
          }),
        ),
      ),
      props.edits && (builds('android') || builds('ios')),
    ),
  )

  const iosNow = () => answer(ios, builds('ios'))
  const androidNow = () => answer(android, builds('android'))
  const appStoreNow = () => answer(appStore, builds('ios'))
  const playNow = () => answer(play, builds('android'))
  const lines = () => {
    const [i, a, s, p] = [iosNow(), androidNow(), appStoreNow(), playNow()]
    return {
      ios: i ? iosSigningLine(i, nowSeconds()) : undefined,
      android: a ? androidSigningLine(a) : undefined,
      appStore: s ? appStoreLine(s) : undefined,
      play: p ? playLine(p) : undefined,
    }
  }
  /** The parts the pipeline's platforms have, once their answers are in. */
  const parts = (): Array<Part> => [
    ...(iosNow() ? (['ios'] as const) : []),
    ...(androidNow() ? (['android'] as const) : []),
    ...(appStoreNow() ? (['appStore'] as const) : []),
    ...(playNow() ? (['play'] as const) : []),
  ]
  const secretNames = () =>
    (answer(secrets)?.secrets ?? []).map((secret) => secret.name)
  const file = () =>
    [props.pipeline.config_path, props.pipeline.workflow]
      .filter(Boolean)
      .join(' · ')
  const identities = (kind: 'android_keystore' | 'ios_distribution') =>
    (answer(library, props.edits)?.identities ?? [])
      .filter((identity) => identity.kind === kind)
      .map((identity) => ({ id: identity.id, title: identity.name }))

  const [editing, setEditing] = createSignal<Part>()
  // One sheet, so one draft: the fields of whichever part is open.
  const [identity, setIdentity] = createSignal(OFF)
  const [on, setOn] = createSignal(false)
  const [destination, setDestination] = createSignal('testflight')
  const [groups, setGroups] = createSignal('')
  const [review, setReview] = createSignal(false)
  const [track, setTrack] = createSignal('internal')
  const [rollout, setRollout] = createSignal(100)
  const [draft, setDraft] = createSignal(false)
  const [apple, setApple] = createSignal<AppleSigning>({
    teamId: '',
    bundleIds: '',
    method: 'app_store',
  })
  const [missing, setMissing] = createSignal<string>()
  const appStoreOfApp = () => answer(stores, props.edits)?.app_store
  /** The Apple key signing would use, when there is one. */
  const keyOfApple = () => {
    const now = iosNow()
    return now ? appleKey(now, appStoreOfApp()) : undefined
  }

  /** The secret that holds the Google Play key: the pipeline's, or the app's. */
  const playSecret = () =>
    playNow()?.config?.service_account_secret ||
    answer(stores, props.edits && builds('android'))?.google_play
      ?.service_account_secret
  const appleRequest = () => appleSigningRequest(apple(), keyOfApple())
  const open = (which: Part) => {
    setMissing(undefined)
    const [i, a, s, p] = [iosNow(), androidNow(), appStoreNow(), playNow()]
    if (which === 'play' && !playSecret()) {
      overlays.notify(`Connect Google Play in ${props.project.name}'s settings`)
      return
    }
    if (which === 'ios' && i) {
      const managed = i.mode === 'api' ? FROM_APPLE : AS_IS
      setIdentity(i.enabled ? (i.identity_id ?? managed) : OFF)
      setApple(appleSigningOf(i, appStoreOfApp()))
    } else if (which === 'android' && a) {
      setIdentity(a.release.enabled ? (a.release.identity_id ?? AS_IS) : OFF)
    } else if (which === 'appStore' && s) {
      setOn(s.config.enabled)
      setDestination(s.config.destination ?? 'testflight')
      setGroups(s.config.testflight_groups.join(', '))
      setReview(s.config.submit_for_review ?? false)
    } else if (which === 'play') {
      setOn(p?.config ? p.config.enabled !== false : false)
      setTrack(p?.config?.track ?? 'internal')
      setRollout(p?.config?.rollout_percent ?? 100)
      setDraft(p?.config?.draft ?? false)
    }
    setEditing(which)
  }
  const send = async (which: Part) => {
    const [i, s, p] = [iosNow(), appStoreNow(), playNow()]
    if (which === 'ios' && i) {
      if (identity() === AS_IS) return
      if (identity() === FROM_APPLE) {
        const request = appleRequest()
        if (request) await actions.setIos.mutate(request)
        return
      }
      await actions.setIos.mutate(
        identity() === OFF
          ? { mode: i.mode, enabled: false }
          : { mode: 'manual', enabled: true, identity_id: identity() },
      )
    } else if (which === 'android') {
      if (identity() === AS_IS) return
      await actions.setAndroid.mutate({
        release:
          identity() === OFF
            ? { enabled: false }
            : { enabled: true, identity_id: identity() },
      })
    } else if (which === 'appStore' && s) {
      await actions.setAppStore.mutate({
        ...s.config,
        enabled: on(),
        destination: destination() === 'app_store' ? 'app_store' : 'testflight',
        testflight_groups: groups()
          .split(',')
          .map((group) => group.trim())
          .filter(Boolean),
        submit_for_review: review(),
      })
    } else if (which === 'play') {
      await actions.setPlay.mutate({
        ...p?.config,
        enabled: on(),
        track: track().trim() || 'internal',
        rollout_percent: draft() ? null : rollout(),
        draft: draft(),
        service_account_secret: playSecret() ?? '',
      })
    }
  }
  const save = async () => {
    const which = editing()
    if (!which) return
    if (which === 'ios' && identity() === FROM_APPLE && !appleRequest()) {
      setMissing('Type the team ID and a bundle ID')
      return
    }
    setMissing(undefined)
    try {
      await send(which)
      setEditing(undefined)
      overlays.notify('Saved')
    } catch {
      // The sheet stays open and says so.
    }
  }
  const saving = () =>
    actions.setIos.isPending ||
    actions.setAndroid.isPending ||
    actions.setAppStore.isPending ||
    actions.setPlay.isPending
  const asked = () => {
    switch (editing()) {
      case 'ios':
        return actions.setIos
      case 'android':
        return actions.setAndroid
      case 'appStore':
        return actions.setAppStore
      case 'play':
        return actions.setPlay
      case undefined:
        return undefined
    }
  }
  const refused = () =>
    missing() ??
    (asked()?.isError ? refusal(asked()?.error, 'Could not save') : undefined)
  const signingChoices = (kind: 'android_keystore' | 'ios_distribution') => [
    { id: OFF, title: 'Off' },
    ...(identity() === AS_IS ? [{ id: AS_IS, title: 'As it is now' }] : []),
    ...identities(kind),
    ...(kind === 'ios_distribution' && keyOfApple() !== undefined
      ? [{ id: FROM_APPLE, title: 'From App Store Connect' }]
      : []),
  ]

  const row = (which: Part) => ({
    title: TITLES[which],
    line: lines()[which],
    known: parts().includes(which),
    onChange: props.edits ? () => open(which) : undefined,
  })

  return (
    <Section title="Setup">
      <Show
        when={ownBuild(props.pipeline)}
        fallback={<Row title="File" meta={<Mono>{file()}</Mono>} />}
      >
        {(builds) => (
          <PipelineBuilds
            pipeline={props.pipeline}
            line={builds()}
            edits={props.edits}
          />
        )}
      </Show>
      <Row
        title="Starts on"
        meta={triggers(props.pipeline, sendsEvents(props.project))}
      />
      <SetupRow {...row('ios')} />
      <SetupRow {...row('android')} />
      <SetupRow {...row('appStore')} />
      <SetupRow {...row('play')} />
      <Show when={secretNames().length > 0}>
        <Row title="Secrets" meta={<Mono>{secretNames().join(', ')}</Mono>} />
      </Show>
      <Sheet
        open={editing() !== undefined}
        title={TITLES[editing() ?? 'ios']}
        verb="Save"
        pending={saving()}
        error={refused()}
        onClose={() => setEditing(undefined)}
        onDone={() => void save()}
      >
        <Switch>
          <Match when={editing() === 'ios'}>
            <Field
              kind="select"
              label="Certificate"
              value={identity()}
              options={signingChoices('ios_distribution')}
              onChange={setIdentity}
            />
            <Show when={identity() === FROM_APPLE}>
              <Field
                kind="code"
                label="Team ID"
                value={apple().teamId}
                onChange={(teamId) => setApple((now) => ({ ...now, teamId }))}
              />
              <Field
                kind="code"
                label="Bundle IDs"
                value={apple().bundleIds}
                placeholder="com.example.app"
                onChange={(bundleIds) =>
                  setApple((now) => ({ ...now, bundleIds }))
                }
              />
              <Field
                kind="select"
                label="Distribution"
                value={apple().method}
                options={DISTRIBUTIONS}
                onChange={(method) =>
                  setApple((now) => ({
                    ...now,
                    method: method === 'ad_hoc' ? 'ad_hoc' : 'app_store',
                  }))
                }
              />
            </Show>
          </Match>
          <Match when={editing() === 'android'}>
            <Field
              kind="select"
              label="Release keystore"
              value={identity()}
              options={signingChoices('android_keystore')}
              onChange={setIdentity}
            />
          </Match>
          <Match when={editing() === 'appStore'}>
            <Field
              kind="toggle"
              label="Publish"
              value={on()}
              onChange={setOn}
            />
            <Field
              kind="select"
              label="Send to"
              value={destination()}
              options={[
                { id: 'testflight', title: 'TestFlight' },
                { id: 'app_store', title: 'App Store' },
              ]}
              onChange={setDestination}
            />
            <Show
              when={destination() === 'app_store'}
              fallback={
                <Field
                  kind="text"
                  label="TestFlight groups"
                  value={groups()}
                  onChange={setGroups}
                />
              }
            >
              <Field
                kind="toggle"
                label="Send for review"
                value={review()}
                onChange={setReview}
              />
            </Show>
          </Match>
          <Match when={editing() === 'play'}>
            <Field
              kind="toggle"
              label="Publish"
              value={on()}
              onChange={setOn}
            />
            <Field
              kind="code"
              label="Track"
              value={track()}
              onChange={setTrack}
            />
            <Field
              kind="toggle"
              label="Keep as a draft"
              value={draft()}
              onChange={setDraft}
            />
            <Show when={!draft()}>
              <Field
                kind="number"
                label="Roll out to"
                unit="%"
                value={rollout()}
                onChange={setRollout}
              />
            </Show>
          </Match>
        </Switch>
      </Sheet>
    </Section>
  )
}
