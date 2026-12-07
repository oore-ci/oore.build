import * as React from 'react'
import * as DrawerPrimitive from '@ui-sdk/react/drawer'
import { cn } from '@/lib/utils'
import { popupContainer } from '@/lib/popup-container'

type SwipeDirection = 'up' | 'down' | 'left' | 'right'

type DrawerContextProps = {
  hasSnapPoints: boolean
  modal: React.ComponentProps<typeof DrawerPrimitive.Drawer>['modal']
  showSwipeHandle: boolean
  swipeDirection: SwipeDirection
}

const DrawerContext = React.createContext<DrawerContextProps | null>(null)

// UI SDK names the edge a drawer comes from, not the way it swipes out.
const SIDES = {
  down: 'bottom',
  up: 'top',
  left: 'left',
  right: 'right',
} as const

function useDrawer() {
  const context = React.useContext(DrawerContext)

  if (!context) {
    throw new Error('useDrawer must be used within a Drawer.')
  }

  return context
}

function Drawer({
  modal = true,
  showSwipeHandle = false,
  snapPoints,
  swipeDirection = 'down',
  ...props
}: Omit<React.ComponentProps<typeof DrawerPrimitive.Drawer>, 'side'> & {
  showSwipeHandle?: boolean
  swipeDirection?: SwipeDirection
}) {
  const hasSnapPoints = snapPoints != null && snapPoints.length > 0
  const contextValue = React.useMemo(
    () => ({ hasSnapPoints, modal, showSwipeHandle, swipeDirection }),
    [hasSnapPoints, modal, showSwipeHandle, swipeDirection],
  )

  return (
    <DrawerContext.Provider value={contextValue}>
      <DrawerPrimitive.Drawer
        container={popupContainer()}
        modal={modal}
        snapPoints={snapPoints}
        side={SIDES[swipeDirection]}
        {...props}
      />
    </DrawerContext.Provider>
  )
}

function DrawerTrigger({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.DrawerTrigger>) {
  return <DrawerPrimitive.DrawerTrigger {...props} />
}

function DrawerClose({
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.DrawerClose>) {
  return <DrawerPrimitive.DrawerClose {...props} />
}

function DrawerOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.DrawerBackdrop>) {
  return (
    <DrawerPrimitive.DrawerBackdrop
      className={cn(
        'fixed inset-0 bg-black/30 select-none supports-backdrop-filter:backdrop-blur-sm',
        className,
      )}
      {...props}
    />
  )
}

function DrawerSwipeHandle({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.DrawerHandle>) {
  return (
    <DrawerPrimitive.DrawerHandle
      aria-label="Resize"
      className={cn(
        'relative z-10 flex shrink-0 cursor-grab group-data-[swipe-axis=x]/drawer-popup:h-full group-data-[swipe-axis=x]/drawer-popup:w-3 group-data-[swipe-axis=x]/drawer-popup:items-center group-data-[swipe-axis=y]/drawer-popup:h-3 group-data-[swipe-axis=y]/drawer-popup:w-full group-data-[swipe-axis=y]/drawer-popup:justify-center group-data-[swipe-direction=down]/drawer-popup:items-end group-data-[swipe-direction=left]/drawer-popup:order-last group-data-[swipe-direction=left]/drawer-popup:justify-start group-data-[swipe-direction=right]/drawer-popup:justify-end group-data-[swipe-direction=up]/drawer-popup:order-last group-data-[swipe-direction=up]/drawer-popup:items-start after:block after:shrink-0 after:rounded-full after:bg-muted group-data-[swipe-axis=x]/drawer-popup:after:h-25 group-data-[swipe-axis=x]/drawer-popup:after:w-1.5 group-data-[swipe-axis=y]/drawer-popup:after:h-1.5 group-data-[swipe-axis=y]/drawer-popup:after:w-25 active:cursor-grabbing',
        className,
      )}
      {...props}
    />
  )
}

function DrawerContent({
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof DrawerPrimitive.DrawerContent>,
  'children'
> & {
  children?: React.ReactNode
}) {
  const { hasSnapPoints, modal, showSwipeHandle, swipeDirection } = useDrawer()
  const swipeAxis =
    swipeDirection === 'down' || swipeDirection === 'up' ? 'y' : 'x'

  return (
    <>
      {modal === true && <DrawerOverlay />}
      <DrawerPrimitive.DrawerContent
        data-swipe-axis={swipeAxis}
        data-swipe-direction={swipeDirection}
        data-snap-points={hasSnapPoints ? '' : undefined}
        className={cn(
          'group/drawer-popup m-(--drawer-inset,0px) flex min-h-0 flex-col rounded-[min(var(--radius-4xl),24px)] border border-popover bg-popover text-sm text-popover-foreground shadow-xl outline-none [--drawer-bleed-background:transparent] [--drawer-inset:--spacing(2)] [--drawer-stacked-shadow:0_-20px_25px_-5px_rgb(0_0_0/0.1),0_-8px_10px_-6px_rgb(0_0_0/0.1)] data-nested-open:overflow-hidden data-nested-open:brightness-95 data-[swipe-axis=x]:h-[calc(100%-2*var(--drawer-inset,0px))] data-[swipe-axis=x]:w-3/4 data-[swipe-axis=x]:flex-row data-[swipe-axis=y]:max-h-[calc(100dvh-6rem)] data-[swipe-axis=y]:w-full data-[swipe-direction=down]:data-nested-drawer-open:shadow-(--drawer-stacked-shadow) data-[swipe-axis=x]:sm:max-w-sm dark:border-border',
          className,
        )}
        {...props}
      >
        {showSwipeHandle && <DrawerSwipeHandle />}
        <div
          data-slot="drawer-content"
          className="flex min-h-0 flex-1 flex-col overflow-hidden overscroll-contain rounded-[inherit] transition-opacity duration-300 ease-[cubic-bezier(0.45,1.005,0,1.005)] select-text group-data-dragging/drawer-popup:select-none group-data-nested-open/drawer-popup:opacity-0"
        >
          {children}
        </div>
      </DrawerPrimitive.DrawerContent>
    </>
  )
}

function DrawerHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="drawer-header"
      className={cn(
        'flex shrink-0 flex-col gap-0.5 p-4 pb-0 group-data-[swipe-axis=y]/drawer-popup:text-center md:gap-1.5 md:text-left',
        className,
      )}
      {...props}
    />
  )
}

function DrawerFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="drawer-footer"
      className={cn(
        'mt-auto flex shrink-0 flex-col-reverse gap-2 p-4 pt-0 sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    />
  )
}

function DrawerTitle({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.DrawerTitle>) {
  return (
    <DrawerPrimitive.DrawerTitle
      className={cn(
        'font-heading text-base font-medium text-foreground',
        className,
      )}
      {...props}
    />
  )
}

function DrawerDescription({
  className,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.DrawerDescription>) {
  return (
    <DrawerPrimitive.DrawerDescription
      className={cn('text-sm text-balance text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Drawer,
  DrawerOverlay,
  DrawerSwipeHandle,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
}
