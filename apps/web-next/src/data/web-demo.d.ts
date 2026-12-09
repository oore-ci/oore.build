// The demo dataset lives in apps/web until the cutover moves it here. Vite
// resolves these through the `web-src/` alias; these declarations keep the
// type checker from walking into the React app.
declare module 'web-src/demo/handlers' {
  import type { RequestHandler } from 'msw'

  export const allHandlers: Array<RequestHandler>
}

declare module 'web-src/demo/seed' {
  export const DEMO_INSTANCE_ID: string
  export const DEMO_INSTANCE_LABEL: string
}

declare module 'web-src/demo/state' {
  export type DemoScenario =
    | 'operating'
    | 'blocked'
    | 'degraded'
    | 'empty'
    | 'setup'
  export function readDemoScenario(search: string): DemoScenario
  export function resetDemoState(scenario?: DemoScenario): void
}

declare module 'web-src/lib/demo-mode' {
  export const READ_ONLY_REASON: string
  export function isDemoMutationBlocked(method: string, path: string): boolean
}
