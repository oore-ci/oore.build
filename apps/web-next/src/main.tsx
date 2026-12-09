import '@fontsource-variable/dm-sans'
import '@fontsource-variable/jetbrains-mono'
import '@ui-sdk/core/layer.css'
import './kit/kit.css'
import { render } from '@solidjs/web'
import { session } from './data/session'
import { openingAddress } from './data/sign-in'
import { App } from './shell/app'

async function boot(): Promise<void> {
  // Replaced at build time, so a production build drops the import with the
  // demo dataset and its request handlers behind it.
  if (import.meta.env.VITE_DEMO_MODE === 'true') {
    const { enableDemo } = await import('./data/demo')
    await enableDemo()
  }
  if (location.pathname === '/setup') {
    const { takeSetupLink } = await import('./data/setup-link')
    takeSetupLink()
  }
  // Before the router reads the address: a redirect made while the app
  // mounts would run outside any loading boundary.
  const instead = openingAddress(
    new URL(location.href),
    session().token !== undefined,
  )
  if (instead) history.replaceState(null, '', instead)
  const root = document.getElementById('app')
  if (root) render(() => <App />, root)
}

void boot()
