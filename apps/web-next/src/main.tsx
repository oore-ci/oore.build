import '@fontsource-variable/dm-sans'
import '@fontsource-variable/jetbrains-mono'
import '@ui-sdk/core/layer.css'
import './kit/kit.css'
import { render } from '@solidjs/web'
import { App } from './shell/app'

async function boot(): Promise<void> {
  // Replaced at build time, so a production build drops the import with the
  // demo dataset and its request handlers behind it.
  if (import.meta.env.VITE_DEMO_MODE === 'true') {
    const { enableDemo } = await import('./data/demo')
    await enableDemo()
  }
  const root = document.getElementById('app')
  if (root) render(() => <App />, root)
}

void boot()
