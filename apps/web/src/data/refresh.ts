// After something changes on the daemon, the answers that depend on it are
// asked for again. Tags are the ones the generated query keys carry.
import { cache } from './cache'
import { queryAsks, queryHasTag } from './live-events'

export function refresh(...tags: Array<string>): void {
  const stale = new Set(tags)
  void cache.invalidateQueries({
    predicate: (query) => queryHasTag(query, stale),
  })
}

/**
 * Asks again only the named operations, such as `listProjects`. A tag can
 * cover far more than changed: every app's own answers carry `Projects`.
 */
export function refreshAsked(...operations: Array<string>): void {
  const stale = new Set(operations)
  void cache.invalidateQueries({
    predicate: (query) => queryAsks(query, stale),
  })
}
