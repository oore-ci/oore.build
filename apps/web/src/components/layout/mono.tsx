import {
  mergeProps,
  renderElement,
  type RenderProp,
} from '@ui-sdk/react/primitive'
import type * as React from 'react'

import { monoVariants, type MonoVariantProps } from '@/lib/recipes'
import { cn } from '@/lib/utils'

/** Machine data such as identifiers, hashes and paths. Renders a `span`. */
export function Mono({
  className,
  render,
  size,
  ...props
}: React.ComponentProps<'span'> & { render?: RenderProp } & MonoVariantProps) {
  return renderElement(
    'span',
    mergeProps({ className: cn(monoVariants({ size }), className) }, props),
    render,
  )
}
