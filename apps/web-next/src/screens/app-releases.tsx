// An app's releases: what is on each track of each store now, then the
// releases before those.
import type { Release } from '@oore/client/models'
import { listReleasesOptions } from '@oore/client/solid-query'
import { useQuery } from '@tanstack/solid-query'
import { For, Show } from 'solid-js'
import { scoped } from '../data/cache'
import { client } from '../data/client'
import { byTrack } from '../data/releases'
import { Empty, Section } from '../kit'
import { ReleaseRow } from './release-row'

const MOST = 200

function Tracks(props: { title: string; releases: Array<Release> }) {
  return (
    <Show when={props.releases.length > 0}>
      <Section title={props.title}>
        <For each={props.releases} keyed={(release) => release.id}>
          {(release) => <ReleaseRow release={release()} by="track" />}
        </For>
      </Section>
    </Show>
  )
}

export function AppReleases(props: { projectId: string }) {
  const listed = useQuery(() =>
    scoped(
      listReleasesOptions({
        client: client(),
        query: { project_id: props.projectId, limit: MOST },
      }),
    ),
  )
  const sorted = () => byTrack(listed.data?.releases ?? [])
  return (
    <Show
      when={(listed.data?.releases.length ?? 0) > 0}
      fallback={<Empty title="No releases yet" />}
    >
      <Tracks title="App Store" releases={sorted().appStore} />
      <Tracks title="Google Play" releases={sorted().play} />
      <Show when={sorted().earlier.length > 0}>
        <Section title="Earlier">
          <For each={sorted().earlier} keyed={(release) => release.id}>
            {(release) => <ReleaseRow release={release()} by="version" />}
          </For>
        </Section>
      </Show>
    </Show>
  )
}
