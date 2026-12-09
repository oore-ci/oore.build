import type { AstroProviderProps } from 'fumadocs-core/framework/astro'
import type { SerializedPageTree } from 'fumadocs-core/source/client'
import type { OpenAPIPageProps } from 'fumadocs-openapi/ui'
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  type DocsPageProps,
} from 'fumadocs-ui/layouts/docs/page'

import { OpenAPIPage } from '@/components/api-page'
import { DocsShell } from '@/components/docs'

export type OpenAPIDocument = {
  description?: string
  operation?: {
    method: string
    operationId: string
    path: string
  }
  props: OpenAPIPageProps
  title: string
}

export function OpenAPIDocs({
  markdownHref,
  openapi,
  page,
  params,
  pathname,
  tree,
}: {
  markdownHref?: string
  openapi: OpenAPIDocument
  page?: DocsPageProps
  params: AstroProviderProps['params']
  pathname: string
  tree: SerializedPageTree
}) {
  return (
    <DocsShell pathname={pathname} params={params} tree={tree}>
      <DocsPage {...page} full>
        <DocsTitle>{openapi.title}</DocsTitle>
        {openapi.description ? (
          <DocsDescription>{openapi.description}</DocsDescription>
        ) : null}
        <DocsBody>
          {openapi.operation || markdownHref ? (
            <div className="not-prose mb-6 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b pb-4 text-sm">
              {openapi.operation ? (
                <>
                  <span className="text-fd-muted-foreground">Operation ID</span>
                  <code className="font-mono">
                    {openapi.operation.operationId}
                  </code>
                </>
              ) : null}
              {markdownHref ? (
                <a
                  className="text-fd-muted-foreground hover:text-fd-foreground ms-auto underline-offset-4 hover:underline"
                  href={markdownHref}
                >
                  View as Markdown
                </a>
              ) : null}
            </div>
          ) : null}
          <OpenAPIPage {...openapi.props} />
        </DocsBody>
      </DocsPage>
    </DocsShell>
  )
}
