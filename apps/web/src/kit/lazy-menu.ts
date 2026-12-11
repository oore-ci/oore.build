// Shared internal lazy handle for Menu so Page and Table avoid duplicating the chunk wrapper.
import { lazy } from 'solid-js'

export const LazyMenu = lazy(() =>
  import('./menu').then((module) => ({ default: module.Menu })),
)
