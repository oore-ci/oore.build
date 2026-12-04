import {
  mergeProps,
  renderElement,
  type RenderProp,
} from '@ui-sdk/react/primitive'
import type * as React from 'react'

import { stackVariants, type StackVariantProps } from '@/lib/recipes'
import { cn } from '@/lib/utils'

export function Stack({
  className,
  fill,
  gap,
  render,
  ...props
}: React.ComponentProps<'div'> & { render?: RenderProp } & StackVariantProps) {
  return renderElement(
    'div',
    mergeProps(
      { className: cn(stackVariants({ fill, gap }), className) },
      props,
    ),
    render,
  )
}
