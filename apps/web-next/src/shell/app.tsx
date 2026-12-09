import { createRouter } from '@solidjs/router'
import { QueryClientProvider } from '@tanstack/solid-query'
import { lazy } from 'solid-js'
import { cache } from '../data/cache'
import { OverlayRoot } from '../kit/overlays'
import { Shell } from './shell'

const Router = createRouter({
  routes: [
    { path: '/', component: lazy(() => import('../screens/home')) },
    // The kit gallery is a reference for people building screens.
    ...(import.meta.env.DEV
      ? [{ path: '/kit', component: lazy(() => import('../screens/kit')) }]
      : []),
    { path: '*rest', component: lazy(() => import('../screens/not-found')) },
  ],
})

export function App() {
  return (
    <QueryClientProvider client={cache}>
      <Router>
        {(props) => (
          <OverlayRoot>
            <Shell>{props.children}</Shell>
          </OverlayRoot>
        )}
      </Router>
    </QueryClientProvider>
  )
}
