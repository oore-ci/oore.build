// One build as a row, the way every list of builds shows it.
import type { Build } from '@oore/client/models'
import { Show } from 'solid-js'
import { isGoing, listState, outcome, progress } from '../data/builds'
import { links } from '../data/links'
import { nowSeconds } from '../data/time'
import { Bad, Row } from '../kit'

export function BuildRow(props: {
  build: Build
  /** Left out where the list is already one app's. */
  app?: boolean
}) {
  const meta = () =>
    [
      props.app === false ? undefined : props.build.context?.project_name,
      `#${props.build.build_number}`,
      props.build.commit_author ??
        props.build.trigger_actor ??
        props.build.branch,
    ]
      .filter(Boolean)
      .join(' · ')
  const ended = () => outcome(props.build, nowSeconds())
  return (
    <Row
      state={listState(props.build)}
      title={
        props.build.commit_title ??
        props.build.context?.pipeline_name ??
        `Build #${props.build.build_number}`
      }
      meta={meta()}
      href={links.build(props.build.id)}
    >
      <Show
        when={!isGoing(props.build)}
        fallback={progress(props.build, nowSeconds())}
      >
        <Show when={ended().bad}>{(bad) => <Bad>{bad()}</Bad>}</Show>
        {ended().rest}
      </Show>
    </Row>
  )
}
