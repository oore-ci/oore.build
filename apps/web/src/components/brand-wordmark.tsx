import { cn } from '@/lib/utils'

/** The Oore wordmark. It takes the surrounding text colour. */
export function BrandWordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="-2 -2 396 104"
      role="img"
      aria-label="Oore"
      fill="none"
      stroke="currentColor"
      strokeWidth="20"
      className={cn('h-5 w-auto shrink-0', className)}
    >
      <circle cx="50" cy="50" r="40" />
      <circle cx="164" cy="50" r="50" fill="currentColor" stroke="none" />
      <path d="M238 0V100M238 52A40 40 0 0 1 278 10" />
      <path d="M302 50H382A40 40 0 1 0 372.6 75.7" strokeLinejoin="round" />
    </svg>
  )
}
