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
import { createMemo, Match, Show, Switch } from 'solid-js'
import { answer } from '../data/answer'
import {
  type AppleSigning,
  appleKey,
  appleSigningOf,
  appleSigningRequest,
  DISTRIBUTIONS,
} from '../data/apple-signing'
import { scoped, spared, when } from '../data/cache'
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
import { Button, Field, Mono, Row, Section, Sheet, useOverlays } from '../kit'
import { PipelineBuilds } from './pipeline-builds'
import { useSheetDraft } from './screen-helpers'

type Part = 'android' | 'appStore' | 'ios' | 'play'

const TITLES = {
  ios: 'iOS signing',
  android: 'Android signing',
  appStore: 'App Store',
  play: 'Google Play',
} satisfies Record<Part, string>

interface SetupEdit {
  part: Part
  identity: string
  on: boolean
  destination: string
  groups: string
  review: boolean
  track: string
  rollout: number
  draft: boolean
  apple: AppleSigning
}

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

const DEFAULT_EDIT: Omit<SetupEdit, 'part'> = {
  identity: OFF,
  on: false,
  destination: 'testflight',
  groups: '',
  review: false,
  track: 'internal',
  rollout: 100,
  draft: false,
  apple: { teamId: '', bundleIds: '', method: 'app_store' },
}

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

  const ios = useQuery(() =>
    when(
      spared(
        scoped(
          getPipelineIosSigningOptions({ client: client(), path: path() }),
        ),
      ),
      builds('ios'),
    ),
  )
  const android = useQuery(() =>
    when(
      spared(
        scoped(
          getPipelineAndroidSigningOptions({ client: client(), path: path() }),
        ),
      ),
      builds('android'),
    ),
  )
  const appStore = useQuery(() =>
    when(
      spared(
        scoped(
          getPipelineAppStorePublishOptions({ client: client(), path: path() }),
        ),
      ),
      builds('ios'),
    ),
  )
  const play = useQuery(() =>
    when(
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
    when(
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
    when(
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
  const lineOf = {
    ios: createMemo(() => {
      const i = iosNow()
      return i ? iosSigningLine(i, nowSeconds()) : undefined
    }),
    android: createMemo(() => {
      const a = androidNow()
      return a ? androidSigningLine(a) : undefined
    }),
    appStore: createMemo(() => {
      const s = appStoreNow()
      return s ? appStoreLine(s) : undefined
    }),
    play: createMemo(() => {
      const p = playNow()
      return p ? playLine(p) : undefined
    }),
  }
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

  const sheet = useSheetDraft<SetupEdit>(
    actions.setIos,
    actions.setAndroid,
    actions.setAppStore,
    actions.setPlay,
  )
  const edit = sheet.draft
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
  const appleRequest = () => {
    const apple = edit()?.apple
    return apple ? appleSigningRequest(apple, keyOfApple()) : undefined
  }
  const open = (which: Part) => {
    const [i, a, s, p] = [iosNow(), androidNow(), appStoreNow(), playNow()]
    if (which === 'play' && !playSecret()) {
      overlays.notify(`Connect Google Play in ${props.project.name}'s settings`)
      return
    }
    const next: SetupEdit = { ...DEFAULT_EDIT, part: which }
    if (which === 'ios' && i) {
      const managed = i.mode === 'api' ? FROM_APPLE : AS_IS
      next.identity = i.enabled ? (i.identity_id ?? managed) : OFF
      next.apple = appleSigningOf(i, appStoreOfApp())
    } else if (which === 'android' && a) {
      next.identity = a.release.enabled ? (a.release.identity_id ?? AS_IS) : OFF
    } else if (which === 'appStore' && s) {
      next.on = s.config.enabled
      next.destination = s.config.destination ?? 'testflight'
      next.groups = s.config.testflight_groups.join(', ')
      next.review = s.config.submit_for_review ?? false
    } else if (which === 'play') {
      next.on = p?.config ? p.config.enabled !== false : false
      next.track = p?.config?.track ?? 'internal'
      next.rollout = p?.config?.rollout_percent ?? 100
      next.draft = p?.config?.draft ?? false
    }
    sheet.open(next)
  }
  const send = async (now: SetupEdit) => {
    const [i, s, p] = [iosNow(), appStoreNow(), playNow()]
    if (now.part === 'ios' && i) {
      if (now.identity === AS_IS) return
      if (now.identity === FROM_APPLE) {
        const request = appleRequest()
        if (request) await actions.setIos.mutate(request)
        return
      }
      await actions.setIos.mutate(
        now.identity === OFF
          ? { mode: i.mode, enabled: false }
          : { mode: 'manual', enabled: true, identity_id: now.identity },
      )
    } else if (now.part === 'android') {
      if (now.identity === AS_IS) return
      await actions.setAndroid.mutate({
        release:
          now.identity === OFF
            ? { enabled: false }
            : { enabled: true, identity_id: now.identity },
      })
    } else if (now.part === 'appStore' && s) {
      await actions.setAppStore.mutate({
        ...s.config,
        enabled: now.on,
        destination:
          now.destination === 'app_store' ? 'app_store' : 'testflight',
        testflight_groups: now.groups
          .split(',')
          .map((group) => group.trim())
          .filter(Boolean),
        submit_for_review: now.review,
      })
    } else if (now.part === 'play') {
      await actions.setPlay.mutate({
        ...p?.config,
        enabled: now.on,
        track: now.track.trim() || 'internal',
        rollout_percent: now.draft ? null : now.rollout,
        draft: now.draft,
        service_account_secret: playSecret() ?? '',
      })
    }
  }
  const save = async () => {
    const now = edit()
    if (!now) return
    if (now.part === 'ios' && now.identity === FROM_APPLE && !appleRequest()) {
      sheet.setMissing('Type the team ID and a bundle ID')
      return
    }
    sheet.setMissing(undefined)
    try {
      await send(now)
      sheet.close()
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
    switch (edit()?.part) {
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
  const signingChoices = (kind: 'android_keystore' | 'ios_distribution') => [
    { id: OFF, title: 'Off' },
    ...(edit()?.identity === AS_IS
      ? [{ id: AS_IS, title: 'As it is now' }]
      : []),
    ...identities(kind),
    ...(kind === 'ios_distribution' && keyOfApple() !== undefined
      ? [{ id: FROM_APPLE, title: 'From App Store Connect' }]
      : []),
  ]
  const patchApple = (next: Partial<AppleSigning>) => {
    const current = edit()?.apple ?? DEFAULT_EDIT.apple
    sheet.patch({ apple: { ...current, ...next } })
  }

  const change = (which: Part) => (props.edits ? () => open(which) : undefined)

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
      <SetupRow
        title={TITLES.ios}
        line={lineOf.ios()}
        known={Boolean(iosNow())}
        onChange={change('ios')}
      />
      <SetupRow
        title={TITLES.android}
        line={lineOf.android()}
        known={Boolean(androidNow())}
        onChange={change('android')}
      />
      <SetupRow
        title={TITLES.appStore}
        line={lineOf.appStore()}
        known={Boolean(appStoreNow())}
        onChange={change('appStore')}
      />
      <SetupRow
        title={TITLES.play}
        line={lineOf.play()}
        known={Boolean(playNow())}
        onChange={change('play')}
      />
      <Show when={secretNames().length > 0}>
        <Row title="Secrets" meta={<Mono>{secretNames().join(', ')}</Mono>} />
      </Show>
      <Sheet
        open={sheet.isOpen()}
        title={TITLES[edit()?.part ?? 'ios']}
        verb="Save"
        pending={saving()}
        error={sheet.error(asked())}
        onClose={sheet.close}
        onDone={() => void save()}
      >
        <Switch>
          <Match when={edit()?.part === 'ios'}>
            <Field
              kind="select"
              label="Certificate"
              value={edit()?.identity ?? OFF}
              options={signingChoices('ios_distribution')}
              onChange={sheet.field('identity')}
            />
            <Show when={edit()?.identity === FROM_APPLE}>
              <Field
                kind="code"
                label="Team ID"
                value={edit()?.apple.teamId ?? ''}
                onChange={(teamId) => patchApple({ teamId })}
              />
              <Field
                kind="code"
                label="Bundle IDs"
                value={edit()?.apple.bundleIds ?? ''}
                placeholder="com.example.app"
                onChange={(bundleIds) => patchApple({ bundleIds })}
              />
              <Field
                kind="select"
                label="Distribution"
                value={edit()?.apple.method ?? 'app_store'}
                options={DISTRIBUTIONS}
                onChange={(method) =>
                  patchApple({
                    method: method === 'ad_hoc' ? 'ad_hoc' : 'app_store',
                  })
                }
              />
            </Show>
          </Match>
          <Match when={edit()?.part === 'android'}>
            <Field
              kind="select"
              label="Release keystore"
              value={edit()?.identity ?? OFF}
              options={signingChoices('android_keystore')}
              onChange={sheet.field('identity')}
            />
          </Match>
          <Match when={edit()?.part === 'appStore'}>
            <Field
              kind="toggle"
              label="Publish"
              value={edit()?.on ?? false}
              onChange={sheet.field('on')}
            />
            <Field
              kind="select"
              label="Send to"
              value={edit()?.destination ?? 'testflight'}
              options={[
                { id: 'testflight', title: 'TestFlight' },
                { id: 'app_store', title: 'App Store' },
              ]}
              onChange={sheet.field('destination')}
            />
            <Show
              when={edit()?.destination === 'app_store'}
              fallback={
                <Field
                  kind="text"
                  label="TestFlight groups"
                  value={edit()?.groups ?? ''}
                  onChange={sheet.field('groups')}
                />
              }
            >
              <Field
                kind="toggle"
                label="Send for review"
                value={edit()?.review ?? false}
                onChange={sheet.field('review')}
              />
            </Show>
          </Match>
          <Match when={edit()?.part === 'play'}>
            <Field
              kind="toggle"
              label="Publish"
              value={edit()?.on ?? false}
              onChange={sheet.field('on')}
            />
            <Field
              kind="code"
              label="Track"
              value={edit()?.track ?? 'internal'}
              onChange={sheet.field('track')}
            />
            <Field
              kind="toggle"
              label="Keep as a draft"
              value={edit()?.draft ?? false}
              onChange={sheet.field('draft')}
            />
            <Show when={!edit()?.draft}>
              <Field
                kind="number"
                label="Roll out to"
                unit="%"
                value={edit()?.rollout ?? 100}
                onChange={sheet.field('rollout')}
              />
            </Show>
          </Match>
        </Switch>
      </Sheet>
    </Section>
  )
}
