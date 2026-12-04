import {
  mergeProps,
  renderElement,
  type RenderProp,
} from '@ui-sdk/react/primitive'
import type * as React from 'react'

import { splitRowVariants } from '@/lib/recipes'
import { cn } from '@/lib/utils'

/** Stacks on phones; one row with the ends pushed apart from `sm` up. */
export function SplitRow({
  className,
  render,
  ...props
}: React.ComponentProps<'div'> & { render?: RenderProp }) {
  return renderElement(
    'div',
    mergeProps({ className: cn(splitRowVariants(), className) }, props),
    render,
  )
}
