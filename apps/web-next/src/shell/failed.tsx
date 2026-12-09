// What the page area shows when a screen's data could not be loaded.
import { cache } from '../data/cache'
import { Empty } from '../kit/section'

export function Failed(props: { cause: unknown; onRetry: () => void }) {
  const why = () =>
    props.cause instanceof Error ? props.cause.message : 'Unknown error'
  const retry = () => {
    // Failed answers go back to "not asked yet", so the retry asks again.
    void cache.resetQueries({
      predicate: (query) => query.state.status === 'error',
    })
    props.onRetry()
  }
  return (
    <div class="page">
      <h1>This page did not load</h1>
      <Empty title={why()} action={{ verb: 'Try again', onAct: retry }} />
    </div>
  )
}
