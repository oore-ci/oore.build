// A language model's explanation of a failed build, in words the page can
// show: who wrote it, when it may be asked again, and its text in parts.
import type { BuildExplanation } from '@oore/client/models'

const MODELS = [
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5'],
] as const

/** A model's name as people say it. Providers answer with dated ids. */
export function modelName(model: string): string {
  return MODELS.find(([id]) => model.startsWith(id))?.[1] ?? model
}

/** "Claude Opus 5.5 · medium confidence": who wrote it and how sure. */
export function writtenBy(
  explanation: Pick<BuildExplanation, 'confidence' | 'model'>,
): string {
  const name = modelName(explanation.model)
  return explanation.confidence
    ? `${name} · ${explanation.confidence} confidence`
    : name
}

/** A new explanation waits this long, as the daemon does. */
const AGAIN_AFTER_SECS = 300

export function mayAskAgain(
  explanation: Pick<BuildExplanation, 'finished_at'>,
  nowSeconds: number,
): boolean {
  return (
    explanation.finished_at == null ||
    nowSeconds - explanation.finished_at >= AGAIN_AFTER_SECS
  )
}

/** A build with no log to read stays unexplained however often it is asked. */
export function worthAsking(
  explanation: Pick<BuildExplanation, 'error'>,
): boolean {
  return explanation.error?.code !== 'nothing_to_explain'
}

/** How long after a build ends an explanation may still arrive on its own. */
const ARRIVES_WITHIN_SECS = 180
const WRITING_POLL_MS = 2000
const ARRIVING_POLL_MS = 5000

/** When to ask again: while it is being written, or may still arrive. */
export function explanationPoll(
  explanation: Pick<BuildExplanation, 'status'> | null | undefined,
  finishedAt: number | null | undefined,
  nowSeconds: number,
): number | false {
  if (explanation?.status === 'pending') return WRITING_POLL_MS
  const recent =
    finishedAt != null && nowSeconds - finishedAt < ARRIVES_WITHIN_SECS
  return explanation === null && recent ? ARRIVING_POLL_MS : false
}

export interface TextPart {
  text: string
  code: boolean
}

/** A sentence split at its backticks: what sat between them is code. */
export function codeParts(text: string): Array<TextPart> {
  return text
    .split('`')
    .map((part, index) => ({ text: part, code: index % 2 === 1 }))
    .filter((part) => part.text !== '')
}

/** The steps to fix it, numbered as they were written. */
export function fixSteps(
  explanation: Pick<BuildExplanation, 'fix_steps'>,
): Array<{ id: string; text: string }> {
  return (explanation.fix_steps ?? []).map((text, index) => ({
    id: `${index}`,
    text: `${index + 1}. ${text}`,
  }))
}
