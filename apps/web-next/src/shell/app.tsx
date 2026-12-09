import { createRouter } from '@solidjs/router'
import { QueryClientProvider } from '@tanstack/solid-query'
import { lazy } from 'solid-js'
import { cache } from '../data/cache'
import { OverlayRoot } from '../kit/overlays'
import { Shell } from './shell'

// Sources used to live at /settings/integrations, and the daemon still sends
// people back there after GitHub or GitLab says yes. The address is put
// right before the router reads it.
const MOVED = '/settings/integrations'
if (location.pathname === MOVED || location.pathname.startsWith(`${MOVED}/`)) {
  history.replaceState(
    null,
    '',
    `/settings/sources${location.pathname.slice(MOVED.length)}${location.search}`,
  )
}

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
      path: '/settings/sources',
      component: lazy(() => import('../screens/sources')),
    },
    {
      path: '/settings/sources/:integrationId',
      component: lazy(() => import('../screens/source')),
    },
    {
      path: '/settings/general',
      component: lazy(() => import('../screens/general')),
    },
    {
      path: '/settings/audit-log',
      component: lazy(() => import('../screens/audit-log')),
    },
    {
      path: '/settings/updates',
      component: lazy(() => import('../screens/updates')),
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
    { path: '/account', component: lazy(() => import('../screens/account')) },
    { path: '/device', component: lazy(() => import('../screens/device')) },
    { path: '/connect', component: lazy(() => import('../screens/connect')) },
    { path: '/login', component: lazy(() => import('../screens/sign-in')) },
    {
      path: '/auth/callback',
      component: lazy(() => import('../screens/signed-in')),
    },
    // The React app had a page per setup step; those addresses still open.
    { path: '/setup', component: lazy(() => import('../screens/setup')) },
    { path: '/setup/*step', component: lazy(() => import('../screens/setup')) },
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
