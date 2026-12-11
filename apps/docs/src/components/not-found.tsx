import type { AstroProviderProps } from 'fumadocs-core/framework/astro'
import { HomeLayout } from 'fumadocs-ui/layouts/home'
import { DefaultNotFound } from 'fumadocs-ui/layouts/home/not-found'

import { baseOptions, DocsRootProvider } from '@/lib/layout.shared'

export function NotFound({
  params,
  pathname,
}: {
  params: AstroProviderProps['params']
  pathname: string
}) {
  return (
    <DocsRootProvider
      pathname={pathname}
      params={params}
      search={{ enabled: false }}
    >
      <HomeLayout {...baseOptions()}>
        <DefaultNotFound />
      </HomeLayout>
    </DocsRootProvider>
  )
}
