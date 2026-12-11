import type { AstroProviderProps } from 'fumadocs-core/framework/astro'
import type { SerializedPageTree } from 'fumadocs-core/source/client'
import { deserializePageTree } from 'fumadocs-core/source/client'
import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { DocsPage, type DocsPageProps } from 'fumadocs-ui/layouts/docs/page'
import { useMemo, type ReactNode } from 'react'

import StaticSearchDialog from '@/components/search'
import { baseOptions, DocsRootProvider } from '@/lib/layout.shared'

export function DocsShell({
  children,
  params,
  pathname,
  tree,
}: {
  children?: ReactNode
  params: AstroProviderProps['params']
  pathname: string
  tree: SerializedPageTree
}) {
  // `deserializePageTree()` mutates its input. Clone the island prop so Astro
  // serializes the original string-only tree after server rendering.
  const loadedTree = useMemo(
    () => deserializePageTree(structuredClone(tree)),
    [tree],
  )

  return (
    <DocsRootProvider
      pathname={pathname}
      params={params}
      search={{ SearchDialog: StaticSearchDialog }}
    >
      <DocsLayout {...baseOptions()} tree={loadedTree}>
        {children}
      </DocsLayout>
    </DocsRootProvider>
  )
}

export function Docs({
  children,
  page,
  params,
  pathname,
  tree,
}: {
  children?: ReactNode
  page?: DocsPageProps
  params: AstroProviderProps['params']
  pathname: string
  tree: SerializedPageTree
}) {
  return (
    <DocsShell pathname={pathname} params={params} tree={tree}>
      <DocsPage {...page}>{children}</DocsPage>
    </DocsShell>
  )
}
