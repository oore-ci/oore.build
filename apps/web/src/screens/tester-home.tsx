// A tester's Home: the newest build of each app, ready to put on a phone.
import type { Artifact, Build } from '@oore/client/models'
import { For, Show } from 'solid-js'
import { buildTitle } from '../data/builds'
import { installDevice, installFor, installsOn } from '../data/installs'
import { links } from '../data/links'
import { nowSeconds, since } from '../data/time'
import { useBuildFiles, useTesterBuilds } from '../data/use-tester-builds'
import { Button, Empty, Page, Row, Section } from '../kit'
import { BuildRow } from './build-row'
import { useArtifactOpen } from './screen-helpers'

/** Earlier builds are for going back a few versions, not for browsing. */
const EARLIER = 12

export default function TesterHome() {
  const sorted = useTesterBuilds()
  const allBuilds = () => {
    const href = links.builds()
    return href ? { title: 'All builds', href } : undefined
  }
  return (
    <Page title="Home">
      <Show
        when={sorted().newest.length > 0}
        fallback={<Empty title="No builds to test yet" />}
      >
        <NewestBuilds builds={sorted().newest} />
      </Show>
      <Show when={sorted().earlier.length > 0}>
        <Section title="Earlier" all={allBuilds()}>
          <For
            each={sorted().earlier.slice(0, EARLIER)}
            keyed={(build) => build.id}
          >
            {(build) => <BuildRow build={build()} />}
          </For>
        </Section>
      </Show>
    </Page>
  )
}

function NewestBuilds(props: { builds: Array<Build> }) {
  const filesOf = useBuildFiles(() => props.builds)
  return (
    <Section title="Newest">
      <For each={props.builds} keyed={(build) => build.id}>
        {(build) => <Newest build={build()} files={filesOf(build().id)} />}
      </For>
    </Section>
  )
}

function Newest(props: { build: Build; files: Array<Artifact> }) {
  const { openingId, open } = useArtifactOpen()
  const device = installDevice(navigator.userAgent)
  const mine = () => installFor(props.files, device, nowSeconds())
  const ended = () => props.build.finished_at ?? props.build.created_at
  return (
    <Row
      title={props.build.context?.project_name ?? props.build.project_id}
      meta={[buildTitle(props.build), installsOn(props.files, nowSeconds())]
        .filter(Boolean)
        .join(' · ')}
      href={links.build(props.build.id)}
    >
      <Show when={mine()} fallback={since(ended())}>
        {(file) => (
          <Button
            pending={openingId() === file().id}
            onClick={() => void open(file(), 'install')}
          >
            Install
          </Button>
        )}
      </Show>
    </Row>
  )
}
