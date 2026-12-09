// The slower look: how builds went over a period, what got worse, and what
// the stores measure. Numbers in words, each with the period before it
// where that helps.
import type {
  BuildInsightsResponse,
  BuildOutcomeTotals,
  FailingPipelineInsights,
  ProjectBuildInsights,
  SlowerStep,
  StoreAppVitals,
  StoreVital,
  StoreVitalKind,
} from '@oore/client/models'
import { took } from '../kit/took'

export const PERIODS = [7, 30, 90] as const
export type Period = (typeof PERIODS)[number]

export function periodTitle(days: Period): string {
  return `Last ${days} days`
}

/** The share of finished builds that passed: "91%". */
export function passed(totals: BuildOutcomeTotals): string | undefined {
  return totals.success_rate === null || totals.success_rate === undefined
    ? undefined
    : `${Math.round(totals.success_rate * 100)}%`
}

function seconds(value: number | null | undefined): string | undefined {
  return value === null || value === undefined ? undefined : took(value * 1000)
}

/** A value beside the one from the period before: "91%, was 88%". */
function against(now: string | undefined, before: string | undefined) {
  if (!now) return undefined
  return before && before !== now ? `${now}, was ${before}` : now
}

/** The period in four numbers. A number nothing was measured for is left out. */
export function healthFacts(
  insights: BuildInsightsResponse,
): Array<{ label: string; value: string }> {
  const facts = [
    {
      label: 'Builds',
      value: against(
        String(insights.totals.finished),
        String(insights.previous_totals.finished),
      ),
    },
    {
      label: 'Passed',
      value: against(passed(insights.totals), passed(insights.previous_totals)),
    },
    {
      label: 'Typical build',
      value: against(
        seconds(insights.duration.p50_seconds),
        seconds(insights.previous_duration.p50_seconds),
      ),
    },
    { label: 'Typical wait', value: seconds(insights.queue_wait.p50_seconds) },
  ]
  return facts.flatMap((fact) =>
    fact.value ? [{ label: fact.label, value: fact.value }] : [],
  )
}

/** Apps with the most builds first. */
export function busiest(
  projects: ReadonlyArray<ProjectBuildInsights>,
): Array<ProjectBuildInsights> {
  return projects.toSorted(
    (one, other) => other.totals.finished - one.totals.finished,
  )
}

export function typical(project: ProjectBuildInsights): string {
  return seconds(project.duration.p50_seconds) ?? ''
}

/** "4 of 12 failed · 3 in a row". */
export function failingLine(pipeline: FailingPipelineInsights): string {
  const share = `${pipeline.failures} of ${pipeline.finished} failed`
  return pipeline.current_streak > 1
    ? `${share} · ${pipeline.current_streak} in a row`
    : share
}

/** "2m 10s, was 1m 30s". */
export function slowerLine(step: SlowerStep): string {
  return `${took(step.after_seconds * 1000)}, was ${took(step.before_seconds * 1000)}`
}

const VITAL = {
  crash_rate: 'Crashes',
  anr_rate: 'Not responding',
  hang_rate: 'Hangs',
  launch_time: 'Launch',
} satisfies Record<StoreVitalKind, string>

function measured(vital: StoreVital): string | undefined {
  if (vital.value === null || vital.value === undefined) return undefined
  if (vital.unit === 'ratio') {
    return `${(vital.value * 100).toFixed(2)}%`
  }
  return `${Math.round(vital.value * 10) / 10} ${vital.unit}`
}

/** A store's number is over the line the store draws for it. */
export function overLimit(vital: StoreVital): boolean {
  return (
    vital.value !== null &&
    vital.value !== undefined &&
    vital.threshold !== null &&
    vital.threshold !== undefined &&
    vital.value > vital.threshold
  )
}

/** What a store measures for an app: "Crashes 0.42% · Hangs 3.1 s/hr". */
export function vitalsLine(app: StoreAppVitals): string | undefined {
  const lines = app.vitals.flatMap((vital) => {
    const value = measured(vital)
    return value ? [`${VITAL[vital.kind]} ${value}`] : []
  })
  return lines.length > 0 ? lines.join(' · ') : undefined
}

/** The numbers over their limit, named: "Crashes over the store's limit". */
export function vitalsTrouble(app: StoreAppVitals): string | undefined {
  if (app.error) return app.error
  const over = app.vitals.filter(overLimit).map((vital) => VITAL[vital.kind])
  return over.length > 0 ? `${over.join(' and ')} over the limit` : undefined
}

export function storeName(app: Pick<StoreAppVitals, 'store'>): string {
  return app.store === 'app_store' ? 'App Store' : 'Google Play'
}
