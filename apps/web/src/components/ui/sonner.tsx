import * as React from 'react'
import { bindPersistentLayer } from '@ui-sdk/core'
import { useTheme } from 'next-themes'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { cssProperties } from '@/lib/css-properties'
import {
  CheckmarkCircle02Icon,
  InformationCircleIcon,
  Alert02Icon,
  MultiplicationSignCircleIcon,
  Loading03Icon,
} from '@hugeicons/core-free-icons'

// Modal popups live in the browser's top layer. Lift the toaster there too so
// toasts stay visible and clickable while a dialog is open.
function AboveModals({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const wrapper = ref.current
    if (!wrapper) return
    wrapper.showPopover()
    const release = bindPersistentLayer(wrapper)
    return () => {
      release()
      wrapper.hidePopover()
    }
  }, [])
  return (
    <div
      ref={ref}
      popover="manual"
      className="inset-auto m-0 size-0 overflow-visible border-0 bg-transparent p-0"
    >
      {children}
    </div>
  )
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme()
  const toasterTheme =
    theme === 'light' || theme === 'dark' || theme === 'system'
      ? theme
      : 'system'

  return (
    <AboveModals>
      <Sonner
        theme={toasterTheme}
        className="toaster group"
        icons={{
          success: (
            <HugeiconsIcon
              icon={CheckmarkCircle02Icon}
              strokeWidth={2}
              className="size-4"
            />
          ),
          info: (
            <HugeiconsIcon
              icon={InformationCircleIcon}
              strokeWidth={2}
              className="size-4"
            />
          ),
          warning: (
            <HugeiconsIcon
              icon={Alert02Icon}
              strokeWidth={2}
              className="size-4"
            />
          ),
          error: (
            <HugeiconsIcon
              icon={MultiplicationSignCircleIcon}
              strokeWidth={2}
              className="size-4"
            />
          ),
          loading: (
            <HugeiconsIcon
              icon={Loading03Icon}
              strokeWidth={2}
              className="size-4 animate-spin"
            />
          ),
        }}
        style={cssProperties({
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
        })}
        toastOptions={{
          classNames: {
            toast: 'cn-toast',
          },
        }}
        {...props}
      />
    </AboveModals>
  )
}

export { Toaster }
