// The link `oore setup` opens carries a token after the `#`. It leaves the
// address bar before anything renders.
import { session } from './session'
import { savedInstances, selectInstance } from './session-edit'
import { setupLink, type SetupLink } from './setup'
import { rereadSetupSession } from './setup-session'

let linked: SetupLink | undefined

/** Run once, before the app renders. */
export function takeSetupLink(): void {
  const link = setupLink(
    new URL(location.href),
    session().instance.baseUrl,
    savedInstances().map((saved) => saved.baseUrl),
  )
  history.replaceState(history.state, '', link.address)
  if (link.use) {
    const next = selectInstance({ baseUrl: link.use })
    if (next) rereadSetupSession(next.instance.id)
  }
  linked = link
}

/** What the link gave. The token is handed over once. */
export function takeLinked(): SetupLink | undefined {
  const given = linked
  linked = undefined
  return given
}
