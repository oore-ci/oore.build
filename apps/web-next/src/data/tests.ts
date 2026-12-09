// What a build's tests said: one line for the page, one row per failure.
import type {
  BuildTestFailure,
  BuildTestResultsResponse,
  BuildTestSummary,
} from '@oore/client/models'

export interface TestsLine {
  failed: boolean
  text: string
}

/** "47 passed", or "2 of 47 failed". Nothing when no test ran. */
export function testsLine(
  summary: BuildTestSummary | null | undefined,
): TestsLine | undefined {
  if (!summary || summary.total === 0) return undefined
  return summary.failed > 0
    ? { failed: true, text: `${summary.failed} of ${summary.total} failed` }
    : { failed: false, text: `${summary.passed} passed` }
}

export interface FailedTest {
  id: string
  name: string
  /** The file the test lives in. */
  file: string
  /** What the test said when it failed, on one line. */
  said: string | undefined
  /** Where it ran and how often it fails. */
  aside: string | undefined
}

/** "Flaky · failed 3 of last 5", from the builds that ran this test. */
function record(failure: BuildTestFailure): string | undefined {
  const runs = failure.history.length
  if (runs < 2) return failure.flaky ? 'Flaky' : undefined
  const failed = failure.history.filter((run) => run.status === 'failed').length
  const count = `ailed ${failed} of last ${runs}`
  return failure.flaky ? `Flaky · f${count}` : `F${count}`
}

/** The failed tests the daemon kept, as it ordered them. */
export function failedTests(
  results: Pick<BuildTestResultsResponse, 'failures' | 'steps'> | undefined,
): Array<FailedTest> {
  const steps = results?.steps ?? []
  // Where a test ran only tells something when tests ran in several places.
  const several = steps.length > 1 || steps.some((step) => step.device)
  return (results?.failures ?? []).map((failure) => {
    const step = steps.find((candidate) => candidate.step === failure.step)
    const where = several ? (step?.device ?? step?.step) : undefined
    return {
      id: [failure.step, failure.suite, failure.name].join('\u001f'),
      name: failure.name,
      file: failure.suite,
      said: failure.message?.replaceAll(/\s+/g, ' ').trim() || undefined,
      aside: [where, record(failure)].filter(Boolean).join(' · ') || undefined,
    }
  })
}

/** "3 more in the log", when the daemon kept fewer failures than it counted. */
export function unlisted(
  results: Pick<BuildTestResultsResponse, 'failures' | 'summary'> | undefined,
): string | undefined {
  const more = (results?.summary?.failed ?? 0) - (results?.failures.length ?? 0)
  return more > 0 ? `${more} more in the log` : undefined
}
