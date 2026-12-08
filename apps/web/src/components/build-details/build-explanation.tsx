import { HugeiconsIcon } from '@hugeicons/react'
import { AiMagicIcon } from '@hugeicons/core-free-icons'

import type {
  BuildExplanation,
  ExplanationConfidence,
  FailureCategory,
} from '@oore/client/models'
import {
  useAiExplainEnabled,
  useBuildExplanation,
  useExplainBuild,
} from '@/hooks/use-ai-explanations'
import { toast } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { WithCode } from '@/components/build-details/build-state-alert'
import { CLAUDE_MODELS } from '@/components/settings/ai-explanations-panel'

const CATEGORY_LABELS = {
  code: 'Code',
  dependencies: 'Dependencies',
  config: 'Configuration',
  signing: 'Signing',
  infrastructure: 'Runner or network',
  flaky: 'Flaky',
  unknown: 'Unclear',
} satisfies Record<FailureCategory, string>

const CONFIDENCE_LABELS = {
  high: 'high confidence',
  medium: 'medium confidence',
  low: 'low confidence',
} satisfies Record<ExplanationConfidence, string>

function modelLabel(model: string) {
  return (
    Object.entries(CLAUDE_MODELS).find(([id]) => id === model)?.[1] ?? model
  )
}

/**
 * A language model's explanation of a failed build, under the failure
 * alert. Shows an Explain button when the owner turned the feature on and
 * the viewer may run builds; stored explanations show to every reader.
 */
export function BuildExplanationPanel({
  buildId,
  canExplain,
}: {
  buildId: string
  canExplain: boolean
}) {
  const enabled = useAiExplainEnabled()
  const query = useBuildExplanation(buildId, true)
  const explain = useExplainBuild(buildId)
  const explanation = query.data
  const mayAsk = enabled && canExplain

  function ask(refresh: boolean) {
    explain.mutate(refresh, {
      onError: (error) => toast.error(`Failed to explain: ${error.message}`),
    })
  }

  if (query.isLoading || query.error) return null

  if (!explanation) {
    if (!mayAsk) return null
    return (
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={explain.isPending}
          onClick={() => ask(false)}
        >
          {explain.isPending ? (
            <Spinner />
          ) : (
            <HugeiconsIcon icon={AiMagicIcon} data-icon="inline-start" />
          )}
          Explain with AI
        </Button>
      </div>
    )
  }

  if (explanation.status === 'pending') {
    return (
      <Card size="sm" aria-live="polite">
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          {modelLabel(explanation.model)} is reading the log. This usually takes
          under a minute.
        </CardContent>
      </Card>
    )
  }

  if (explanation.status === 'failed') {
    return (
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <span>
            Could not explain this failure. {explanation.error?.message ?? ''}
          </span>
          {mayAsk ? (
            <Button
              variant="outline"
              size="sm"
              disabled={explain.isPending}
              onClick={() => ask(true)}
            >
              Try again
            </Button>
          ) : null}
        </CardContent>
      </Card>
    )
  }

  return (
    <ReadyExplanation
      explanation={explanation}
      onRefresh={mayAsk ? () => ask(true) : undefined}
      refreshing={explain.isPending}
    />
  )
}

function ReadyExplanation({
  explanation,
  onRefresh,
  refreshing,
}: {
  explanation: BuildExplanation
  onRefresh?: () => void
  refreshing: boolean
}) {
  const fixSteps = explanation.fix_steps ?? []
  const relevantLines = explanation.relevant_lines ?? []
  const about = [
    modelLabel(explanation.model),
    explanation.confidence
      ? CONFIDENCE_LABELS[explanation.confidence]
      : undefined,
  ].filter(Boolean)
  return (
    <Card size="sm" aria-label="AI explanation">
      <CardHeader>
        <CardTitle className="flex min-w-0 items-start gap-2 text-sm">
          <HugeiconsIcon
            icon={AiMagicIcon}
            size={16}
            className="mt-0.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0">{explanation.summary}</span>
        </CardTitle>
        {explanation.category && explanation.category !== 'unknown' ? (
          <CardAction>
            <Badge variant="outline">
              {CATEGORY_LABELS[explanation.category]}
            </Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3 text-sm">
        {explanation.cause ? (
          <p className="max-w-[75ch] text-muted-foreground">
            <WithCode text={explanation.cause} />
          </p>
        ) : null}
        {fixSteps.length ? (
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">To fix it</span>
            <ol className="flex max-w-[75ch] list-decimal flex-col gap-1 ps-5 text-muted-foreground">
              {fixSteps.map((step, index) => (
                <li key={index}>
                  <WithCode text={step} />
                </li>
              ))}
            </ol>
          </div>
        ) : null}
        {relevantLines.length ? (
          <pre className="rounded-lg border bg-muted/40 px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap">
            {relevantLines.join('\n')}
          </pre>
        ) : null}
      </CardContent>
      <CardFooter className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          Written by AI ({about.join(', ')}). Check it before acting on it.
        </span>
        {onRefresh ? (
          <Button
            variant="ghost"
            size="xs"
            disabled={refreshing}
            onClick={onRefresh}
          >
            Explain again
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  )
}
