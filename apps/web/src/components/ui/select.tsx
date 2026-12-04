import * as React from 'react'
import type { ListData } from '@ui-sdk/core/select'
import * as SelectPrimitive from '@ui-sdk/react/select'
import { cn } from '@/lib/utils'
import { popupContainer } from '@/lib/popup-container'
import { HugeiconsIcon } from '@hugeicons/react'
import { UnfoldMoreIcon, Tick02Icon } from '@hugeicons/core-free-icons'

type SelectItems<T> =
  | SelectPrimitive.SelectProps<T>['items']
  | ReadonlyArray<SelectItemData<T>>
  | Readonly<Record<string, string>>

type DistributiveOmit<P, K extends PropertyKey> = P extends unknown
  ? Omit<P, K>
  : never

type SelectItemData<T> = { value: T; label: string; disabled?: boolean }

function toListData<T>(items: SelectItems<T>) {
  if (items === undefined) return undefined
  if (Array.isArray(items)) {
    // SAFETY: an array is already ListData, or a list of { value, label }
    // items, which ListData accepts.
    return [...items] as ListData<T>
  }
  // SAFETY: a record's keys are its values, so T is string here.
  return Object.entries(items).map(([value, label]) => ({
    value,
    label,
  })) as ListData<T>
}

function Select<T = string, Multiple extends boolean | undefined = false>({
  items,
  ...props
}: DistributiveOmit<SelectPrimitive.SelectProps<T, Multiple>, 'items'> & {
  items?: SelectItems<T>
}) {
  return (
    <SelectPrimitive.Select<T, Multiple>
      container={popupContainer()}
      items={toListData(items)}
      // SAFETY: props is SelectProps without items, split over the
      // multiple/single union; items is passed separately above.
      {...(props as SelectPrimitive.SelectProps<T, Multiple>)}
    />
  )
}

function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectGroup>) {
  return (
    <SelectPrimitive.SelectGroup
      className={cn('scroll-my-1.5 p-1', className)}
      {...props}
    />
  )
}

function SelectValue({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectValue>) {
  return (
    <SelectPrimitive.SelectValue
      className={cn('flex flex-1 text-left', className)}
      {...props}
    />
  )
}

function SelectTrigger({
  className,
  size = 'default',
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof SelectPrimitive.SelectTrigger>,
  'children'
> & {
  children?: React.ReactNode
  size?: 'sm' | 'default'
}) {
  return (
    <SelectPrimitive.SelectTrigger
      data-size={size}
      className={cn(
        'flex w-fit items-center justify-between gap-1.5 rounded-2xl border border-transparent bg-input/50 px-3 py-2 text-sm ' +
          'whitespace-nowrap transition-[color,box-shadow] duration-200 outline-none focus-visible:border-ring focus-visible:ring-3 ' +
          'focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 ' +
          'aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-8 ' +
          "data-[size=sm]:h-7 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <HugeiconsIcon
        icon={UnfoldMoreIcon}
        strokeWidth={2}
        className="pointer-events-none size-4 text-muted-foreground"
      />
    </SelectPrimitive.SelectTrigger>
  )
}

function SelectContent({
  className,
  side = 'bottom',
  sideOffset = 4,
  align = 'center',
  alignOffset = 0,
  alignItemWithTrigger = true,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectContent>) {
  return (
    <SelectPrimitive.SelectContent
      side={side}
      sideOffset={sideOffset}
      align={align}
      alignOffset={alignOffset}
      alignItemWithTrigger={alignItemWithTrigger}
      data-align-trigger={alignItemWithTrigger}
      className={cn(
        'relative max-h-(--available-height) w-max max-w-[min(var(--available-width),32rem)] min-w-[max(var(--anchor-width),--spacing(36))] origin-(--transform-origin) animate-none! overflow-auto rounded-2xl bg-popover/70 text-popover-foreground shadow-lg ring-1 ring-foreground/5 duration-100 before:pointer-events-none before:absolute before:inset-0 before:-z-1 before:rounded-[inherit] before:backdrop-blur-2xl before:backdrop-saturate-150 data-[align-trigger=true]:animate-none data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot$=-item]:focus:bg-foreground/10 **:data-[slot$=-item]:data-highlighted:bg-foreground/10 **:data-[slot$=-separator]:bg-foreground/5 **:data-[slot$=-trigger]:focus:bg-foreground/10 **:data-[slot$=-trigger]:aria-expanded:bg-foreground/10! **:data-[variant=destructive]:**:text-accent-foreground! **:data-[variant=destructive]:text-accent-foreground! **:data-[variant=destructive]:focus:bg-foreground/10! dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
        className,
      )}
      {...props}
    />
  )
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectGroupLabel>) {
  return (
    <SelectPrimitive.SelectGroupLabel
      className={cn('px-2 py-1 text-xs text-muted-foreground', className)}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SelectPrimitive.SelectItem>, 'children'> & {
  children?: React.ReactNode
}) {
  return (
    <SelectPrimitive.SelectItem
      className={cn(
        "relative flex min-h-7 w-full cursor-default items-center gap-2 rounded-xl py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.SelectItemText className="flex flex-1 shrink-0 gap-2 whitespace-nowrap">
        {children}
      </SelectPrimitive.SelectItemText>
      <SelectPrimitive.SelectItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <HugeiconsIcon
          icon={Tick02Icon}
          strokeWidth={2}
          className="pointer-events-none"
        />
      </SelectPrimitive.SelectItemIndicator>
    </SelectPrimitive.SelectItem>
  )
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectSeparator>) {
  return (
    <SelectPrimitive.SelectSeparator
      className={cn('pointer-events-none -mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
