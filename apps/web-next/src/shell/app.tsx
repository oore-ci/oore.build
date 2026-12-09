import { createRouter } from '@solidjs/router'
import { QueryClientProvider } from '@tanstack/solid-query'
import { lazy } from 'solid-js'
import { cache } from '../data/cache'
import { OverlayRoot } from '../kit/overlays'
import { Shell } from './shell'

const Router = createRouter({
  routes: [
    { path: '/', component: lazy(() => import('../screens/home')) },
    { path: '/apps', component: lazy(() => import('../screens/apps')) },
    {
      path: '/apps/:projectId',
      component: lazy(() => import('../screens/app')),
    },
    {
      path: '/apps/:projectId/pipelines/:pipelineId',
      component: lazy(() => import('../screens/pipeline')),
    },
    { path: '/builds', component: lazy(() => import('../screens/builds')) },
    {
      path: '/builds/:buildId',
      component: lazy(() => import('../screens/build')),
    },
    {
      path: '/settings/runners',
      component: lazy(() => import('../screens/runners')),
    },
    {
      path: '/settings/runners/:runnerId',
      component: lazy(() => import('../screens/runner')),
    },
    {
      path: '/settings/artifacts',
      component: lazy(() => import('../screens/storage')),
    },
    {
      path: '/settings/api-tokens',
      component: lazy(() => import('../screens/api-tokens')),
    },
    {
      path: '/settings/secrets',
      component: lazy(() => import('../screens/store-keys')),
    },
    {
      path: '/settings/testers',
      component: lazy(() => import('../screens/tester-groups')),
    },
    {
      path: '/settings/notifications',
      component: lazy(() => import('../screens/channels')),
    },
    {
      path: '/settings/notifications/:channelId',
      component: lazy(() => import('../screens/channel')),
    },
    {
      path: '/settings/users',
      component: lazy(() => import('../screens/users')),
    },
    {
      path: '/insights',
      component: lazy(() => import('../screens/insights')),
    },
    {
      path: '/approvals',
      component: lazy(() => import('../screens/approvals')),
    },
    {
      path: '/approvals/:approvalId',
      component: lazy(() => import('../screens/approval')),
    },
    {
      path: '/releases/:releaseId',
      component: lazy(() => import('../screens/release')),
    },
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
