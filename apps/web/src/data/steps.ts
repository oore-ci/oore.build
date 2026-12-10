// A build's log is one stream of lines. The runner marks where each step
// starts and ends, and the build keeps each finished step's time. This file
// turns the two into the steps and lines the build page shows.
import type { BuildLogChunk, StepResult } from '@oore/client/models'
import * as v from 'valibot'
import type { LogLine, StateName, Step } from '../kit'

/** Names for the build steps that can be retried on their own. */
const RETRY_LABELS = new Map([
  ['publish-play', 'Google Play upload'],
  ['publish-app-store', 'App Store upload'],
])

export function retryLabel(step: string): string {
  return RETRY_LABELS.get(step) ?? step
}

/** Labels for the steps the runner adds around a pipeline's own steps. */
const RUNNER_LABELS = new Map([
  ['checkout', 'Check out code'],
  ['vm-start', 'Start VM'],
  ['flutter-version', 'Set up Flutter'],
  ['android-sign', 'Verify Android signing'],
  ['ios-sign', 'Sign iOS app'],
  ['analyze', 'Analyze code'],
  ['artifacts', 'Collect artifacts'],
  ['publish-play', 'Upload to Google Play'],
  ['publish-app-store', 'Upload to App Store Connect'],
  ['rehearse-play', 'Rehearse Google Play release'],
  ['rehearse-app-store', 'Rehearse App Store submission'],
])

const STAGE_LABELS = new Map([
  ['pre_build', 'Pre-build'],
  ['build', 'Build'],
  ['post_build', 'Post-build'],
])

/** The name a v1 pipeline gives its unnamed commands, such as `pre_build-1`. */
const NUMBERED = /^(pre_build|build|post_build)-(\d+)$/

/**
 * What a step is called on screen. Runner steps and the numbered commands of
 * a v1 pipeline get readable names; a step the pipeline file names keeps its
 * own. `names` lists the build's steps, so a stage's command is only numbered
 * when the stage has more than one.
 */
export function stepTitle(name: string, names: Iterable<string> = []): string {
  const runner = RUNNER_LABELS.get(name)
  if (runner) return runner
  const numbered = NUMBERED.exec(name)
  if (!numbered) return name
  const [, stage = '', index = ''] = numbered
  const label = STAGE_LABELS.get(stage) ?? stage
  const hasSibling = [...names].some(
    (other) => other !== name && NUMBERED.exec(other)?.[1] === stage,
  )
  return hasSibling || index !== '1' ? `${label} ${index}` : label
}

export function stepState(status: string): StateName {
  switch (status) {
    case 'succeeded':
      return 'ok'
    case 'running':
      return 'run'
    case 'failed':
    case 'timed_out':
      return 'bad'
    case 'skipped':
    case 'canceled':
      return 'skip'
    default:
      return 'wait'
  }
}

const MARKER = '[oore-step] '

const markerSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    event: v.picklist(['start', 'end']),
    name: v.pipe(v.string(), v.trim(), v.minLength(1)),
    status: v.optional(v.string()),
    command: v.optional(v.string()),
  }),
)

function readMarker(content: string) {
  if (!content.startsWith(MARKER)) return undefined
  const marker = v.safeParse(markerSchema, content.slice(MARKER.length))
  // A line that only looks like a marker is ordinary output.
  return marker.success ? marker.output : undefined
}

export interface StepLog {
  name: string
  title: string
  status: string
  command: string | undefined
  /** Absent while the step runs, and for a step that left no result. */
  result: StepResult | undefined
  lines: Array<BuildLogChunk>
}

export interface ReadLog {
  /** The build's steps in the order they ran, each with its own lines. */
  steps: Array<StepLog>
  /**
   * Lines no step claims. A log without markers is all loose lines; a
   * marked one has a few, written between steps.
   */
  loose: Array<BuildLogChunk>
}

export function readLog(
  chunks: ReadonlyArray<BuildLogChunk>,
  results: ReadonlyArray<StepResult>,
): ReadLog {
  const steps = new Map<string, StepLog>()
  const step = (name: string): StepLog => {
    const known = steps.get(name)
    if (known) return known
    const added: StepLog = {
      name,
      title: name,
      status: 'pending',
      command: undefined,
      result: undefined,
      lines: [],
    }
    steps.set(name, added)
    return added
  }

  const loose: Array<BuildLogChunk> = []
  let open: string | undefined
  for (const chunk of chunks) {
    const marker = readMarker(chunk.content)
    if (!marker) {
      if (open) step(open).lines.push(chunk)
      else loose.push(chunk)
      continue
    }
    const marked = step(marker.name)
    if (marker.event === 'start') {
      marked.status = 'running'
      marked.command = marker.command?.trim() || marked.command
      open = marker.name
    } else {
      marked.status = marker.status?.trim() || 'succeeded'
      if (open === marker.name) open = undefined
    }
  }
  for (const result of results) {
    const finished = step(result.name)
    finished.status = result.status
    finished.result = result
  }

  // Finished steps go by their recorded start. A step without a result is
  // running or never reported, and comes after them in the order it logged.
  const found = [...steps.values()]
  const order = new Map(found.map((each, index) => [each.name, index]))
  const rank = (each: StepLog) =>
    each.result ? each.result.started_at : Number.POSITIVE_INFINITY
  found.sort(
    (a, b) =>
      rank(a) - rank(b) || (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0),
  )
  for (const each of found) each.title = stepTitle(each.name, steps.keys())
  return { steps: found, loose }
}

/** Loose lines as one log, for a build whose log names no steps. */
export function looseLog(lines: Array<BuildLogChunk>, status: string): StepLog {
  return {
    name: '',
    title: 'Log',
    status,
    command: undefined,
    result: undefined,
    lines,
  }
}

const SECOND = 1000

/**
 * The steps on the build's time axis. A step without a recorded time starts
 * where the one before it ended; one that is running lasts until now.
 */
export function timeline(
  steps: ReadonlyArray<StepLog>,
  startedAt: number | undefined,
  nowSeconds: number,
): Array<Step> {
  const origin =
    startedAt ??
    steps.find((step) => step.result)?.result?.started_at ??
    nowSeconds
  let end = 0
  return steps.map((step) => {
    const start = step.result
      ? Math.max(0, (step.result.started_at - origin) * SECOND)
      : end
    const duration = step.result
      ? Math.max(0, step.result.duration_ms)
      : step.status === 'running'
        ? Math.max(0, (nowSeconds - origin) * SECOND - start)
        : 0
    end = Math.max(end, start + duration)
    return {
      id: step.name,
      title: step.title,
      state: stepState(step.status),
      start,
      duration,
    }
  })
}

// oxlint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
// oxlint-disable-next-line no-control-regex
const ANSI_RED = /\u001b\[(?:\d+;)*(?:31|91)(?:;\d+)*m/
// oxlint-disable-next-line no-control-regex
const ANSI_DIM = /\u001b\[(?:\d+;)*(?:2|90)(?:;\d+)*m/
const OORE_PREFIX = /^\[oore-[a-z-]+\]\s*/

const ERROR_PATTERNS = [
  // The Kotlin compiler's error lines.
  /^e: /,
  /^(?:error|fatal|failure|exception|panic)(?:\b|:)/i,
  /(?:^|\s)(?:error|fatal|exception|panic):\s/i,
  /\b(?:build failed|failed with|execution failed|uncaught exception)\b/i,
]

/** Does this line read as an error, by what tools usually print? */
export function isErrorLine(text: string): boolean {
  const line = text.trim()
  if (!line || line.startsWith('$ ')) return false
  return ERROR_PATTERNS.some((pattern) => pattern.test(line))
}

function failed(step: StepLog): boolean {
  return step.status === 'failed' || step.status === 'timed_out'
}

type Kind = LogLine['kind']

function kindOf(
  chunk: BuildLogChunk,
  text: string,
  marksErrors: boolean,
): Kind {
  if (text.startsWith('$ ')) return 'cmd'
  if (marksErrors && (isErrorLine(text) || ANSI_RED.test(chunk.content))) {
    return 'err'
  }
  if (OORE_PREFIX.test(text) || ANSI_DIM.test(chunk.content)) return 'dim'
  return undefined
}

// A live log is read again on every new line; each line is worked out once.
const plain = new WeakMap<BuildLogChunk, { text: string; kind: Kind }>()
const inFailed = new WeakMap<BuildLogChunk, { text: string; kind: Kind }>()

/**
 * A step's lines as the Log shows them. Colour codes are dropped: a log is
 * ink on the page, and red is kept for the errors of a step that failed.
 */
export function logLines(step: StepLog): Array<LogLine> {
  const marksErrors = failed(step)
  const known = marksErrors ? inFailed : plain
  return step.lines.map((chunk, index) => {
    let read = known.get(chunk)
    if (!read) {
      const text = chunk.content.replace(ANSI, '')
      read = { text, kind: kindOf(chunk, text, marksErrors) }
      known.set(chunk, read)
    }
    const line: LogLine = { n: index + 1, text: read.text }
    if (read.kind) line.kind = read.kind
    return line
  })
}

/**
 * The line that best explains a failed step: its last error-looking line,
 * else its last line that says anything.
 */
export function failureLine(step: StepLog): string | undefined {
  if (!failed(step)) return undefined
  const textOf = (chunk: BuildLogChunk) => chunk.content.replace(ANSI, '')
  const said = step.lines.filter((chunk) => textOf(chunk).trim())
  // A device step ends with the runner removing its simulator or emulator,
  // which never explains the failure.
  const explaining = said.filter(
    (chunk) => !textOf(chunk).startsWith('[oore-device]'),
  )
  const chunk =
    said.findLast((candidate) => isErrorLine(textOf(candidate))) ??
    explaining.at(-1) ??
    said.at(-1)
  return chunk ? textOf(chunk).replace(OORE_PREFIX, '').trim() : undefined
}

/** The whole log as a file: every line, markers left out. */
export function logText(chunks: ReadonlyArray<BuildLogChunk>): string {
  return chunks
    .filter((chunk) => !chunk.content.startsWith(MARKER))
    .map((chunk) => chunk.content.replace(ANSI, ''))
    .join('\n')
}
