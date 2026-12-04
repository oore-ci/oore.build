import {
  mergeProps,
  renderElement,
  type RenderProp,
} from '@ui-sdk/react/primitive'
import type * as React from 'react'

import { textVariants, type TextVariantProps } from '@/lib/recipes'
import { cn } from '@/lib/utils'

/** Secondary copy. Renders a `p`; pass `render={<span />}` for inline text. */
export function Text({
  className,
  render,
  variant,
  ...props
}: React.ComponentProps<'p'> & { render?: RenderProp } & TextVariantProps) {
  return renderElement(
    'p',
    mergeProps({ className: cn(textVariants({ variant }), className) }, props),
    render,
  )
}
