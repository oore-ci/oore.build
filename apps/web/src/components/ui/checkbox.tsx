'use client'

import * as React from 'react'
import {
  CheckboxIndicator,
  Checkbox as CheckboxPrimitive,
} from '@ui-sdk/react/checkbox'
import { cn } from '@/lib/utils'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'

function Checkbox({
  className,
  checked,
  indeterminate = false,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive> & {
  indeterminate?: boolean
}) {
  return (
    <CheckboxPrimitive
      checked={indeterminate ? 'indeterminate' : checked}
      className={cn(
        'peer relative flex size-4 shrink-0 items-center justify-center rounded-[5px] border border-muted-foreground bg-background transition-shadow outline-none group-has-disabled/field:opacity-50 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary',
        className,
      )}
      {...props}
    >
      <CheckboxIndicator className="grid place-content-center text-current transition-none [&>svg]:size-3.5">
        <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} />
      </CheckboxIndicator>
    </CheckboxPrimitive>
  )
}

export { Checkbox }
