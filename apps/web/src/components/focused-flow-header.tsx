import { BrandWordmark } from '@/components/brand-wordmark'
import { Text } from '@/components/layout/text'

/**
 * The header every focused flow (sign-in, setup, sign-in callback) opens with,
 * so moving between them never changes the page's anchor.
 */
export function FocusedFlowHeader({
  title,
  description,
}: {
  title: string
  description?: string
}) {
  return (
    <header className="space-y-4 text-center">
      <BrandWordmark className="mx-auto h-7" />
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? (
          <Text variant="muted" className="text-balance">
            {description}
          </Text>
        ) : null}
      </div>
    </header>
  )
}
