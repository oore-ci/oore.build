// One release as a row. A list that is already one track's names the
// version; a list that is one version's names where it went.
import type { Release } from '@oore/client/models'
import { links } from '../data/links'
import {
  destination,
  releaseState,
  standing,
  trackTitle,
  versionLabel,
} from '../data/releases'
import { nowSeconds, since } from '../data/time'
import { Row } from '../kit'

export function ReleaseRow(props: {
  release: Release
  /** What the row is named by; the rest goes beside it. */
  by: 'track' | 'version' | 'store'
}) {
  const title = () => {
    if (props.by === 'track') return trackTitle(props.release)
    if (props.by === 'store') return destination(props.release)
    return versionLabel(props.release)
  }
  const lead = () => {
    if (props.by === 'track') return versionLabel(props.release)
    if (props.by === 'version') return destination(props.release)
    return undefined
  }
  return (
    <Row
      state={releaseState(props.release)}
      title={title()}
      meta={[lead(), standing(props.release, nowSeconds())]
        .filter(Boolean)
        .join(' · ')}
      href={links.release(props.release.id)}
    >
      {since(props.release.updated_at)}
    </Row>
  )
}
