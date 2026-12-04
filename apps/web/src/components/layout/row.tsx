import {
  mergeProps,
  renderElement,
  type RenderProp,
} from '@ui-sdk/react/primitive'
import type * as React from 'react'

import { rowVariants, type RowVariantProps } from '@/lib/recipes'
import { cn } from '@/lib/utils'

export function Row({
  className,
  gap,
  render,
  ...props
}: React.ComponentProps<'div'> & { render?: RenderProp } & RowVariantProps) {
  return renderElement(
    'div',
    mergeProps({ className: cn(rowVariants({ gap }), className) }, props),
    render,
  )
}
