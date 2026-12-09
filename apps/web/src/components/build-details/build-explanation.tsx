import { HugeiconsIcon } from '@hugeicons/react'
import { useId, useState } from 'react'
import { AiMagicIcon, ArrowDown01Icon } from '@hugeicons/core-free-icons'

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
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { WithCode } from '@/components/build-details/build-state-alert'
import { CLAUDE_MODELS } from '@/components/settings/ai-explanations-panel'

const CATEGORY_LABELS = {
  code: 'Code issue',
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

/** "Explain again" waits this long, as the server does. */
const REFRESH_COOLDOWN_SECS = 300

function modelLabel(model: string) {
  // Providers may answer with a dated or suffixed ID.
  return (
    Object.entries(CLAUDE_MODELS).find(([id]) => model.startsWith(id))?.[1] ??
    model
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
  finishedAt,
}: {
  buildId: string
  canExplain: boolean
  finishedAt?: number | null
}) {
  const enabled = useAiExplainEnabled()
  const query = useBuildExplanation(buildId, true, enabled ? finishedAt : null)
  const explain = useExplainBuild(buildId)
  // An answer the viewer just asked for opens; a stored one stays folded.
  const [asked, setAsked] = useState(false)
  const explanation = query.data
  const mayAsk = enabled && canExplain

  function ask(refresh: boolean) {
    setAsked(true)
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
    // Nobody can fix a build with no log to read by asking again.
    if (!mayAsk || explanation.error?.code === 'nothing_to_explain') return null
    return (
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <span>
            Could not explain this failure. {explanation.error?.message ?? ''}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={explain.isPending}
            onClick={() => ask(true)}
          >
            Try again
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <ReadyExplanation
      key={explanation.finished_at ?? 0}
      explanation={explanation}
      defaultOpen={asked}
      onRefresh={mayAsk ? () => ask(true) : undefined}
      refreshing={explain.isPending}
    />
  )
}

function ReadyExplanation({
  explanation,
  defaultOpen,
  onRefresh,
  refreshing,
}: {
  explanation: BuildExplanation
  defaultOpen: boolean
  onRefresh?: () => void
  refreshing: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [now] = useState(() => Math.floor(Date.now() / 1000))
  const contentId = useId()
  const fixSteps = explanation.fix_steps ?? []
  const relevantLines = explanation.relevant_lines ?? []
  const about = [
    modelLabel(explanation.model),
    explanation.confidence
      ? CONFIDENCE_LABELS[explanation.confidence]
      : undefined,
  ].filter(Boolean)
  const coolingDown =
    explanation.finished_at != null &&
    now - explanation.finished_at < REFRESH_COOLDOWN_SECS
  return (
    <Card size="sm" aria-label="AI explanation">
      <CardHeader>
        <CardTitle className="min-w-0 text-sm">
          <button
            type="button"
            className="flex w-full min-w-0 items-start gap-2 text-start"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setOpen(!open)}
          >
            <HugeiconsIcon
              icon={AiMagicIcon}
              size={16}
              className="mt-0.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1">{explanation.summary}</span>
            {explanation.category && explanation.category !== 'unknown' ? (
              <Badge variant="outline" className="shrink-0">
                {CATEGORY_LABELS[explanation.category]}
              </Badge>
            ) : null}
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={16}
              className={cn(
                'mt-0.5 shrink-0 text-muted-foreground transition-transform',
                open && 'rotate-180',
              )}
            />
          </button>
        </CardTitle>
      </CardHeader>
      {open ? (
        <>
          <CardContent
            id={contentId}
            className="flex min-w-0 flex-col gap-3 text-sm"
          >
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
            {onRefresh && !coolingDown ? (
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
        </>
      ) : null}
    </Card>
  )
}
