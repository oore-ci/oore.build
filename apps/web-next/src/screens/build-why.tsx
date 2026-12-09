// Why a build failed, as a language model read it from the log, and the
// tests that failed in it.
import type {
  BuildExplanation,
  BuildTestResultsResponse,
} from '@oore/client/models'
import { For, Show } from 'solid-js'
import {
  codeParts,
  fixSteps,
  mayAskAgain,
  modelName,
  worthAsking,
  writtenBy,
} from '../data/explanation'
import { failedTests, unlisted } from '../data/tests'
import { nowSeconds } from '../data/time'
import { Button, Mono, Row, Section } from '../kit'

/** A sentence with what sat between backticks set as code. */
function Said(props: { text: string }) {
  return (
    <For each={codeParts(props.text)} keyed={false}>
      {(part) => (
        <Show when={part().code} fallback={part().text}>
          <Mono>{part().text}</Mono>
        </Show>
      )}
    </For>
  )
}

export function Why(props: {
  explanation: BuildExplanation
  /** Whether this person may have a model explain the build. */
  mayAsk: boolean
  asking: boolean
  onAsk: () => void
}) {
  const steps = () =>
    fixSteps(props.explanation)
      .map((step) => step.text)
      .join('\n')
  return (
    <>
      <Show when={props.explanation.status === 'pending'}>
        <Section title="Why it failed">
          <Row
            state="run"
            title={`${modelName(props.explanation.model)} is reading the log`}
          />
        </Section>
      </Show>
      <Show
        when={
          props.explanation.status === 'failed' &&
          props.mayAsk &&
          worthAsking(props.explanation)
        }
      >
        <Section title="Why it failed">
          <Row
            title="Could not explain this failure"
            meta={props.explanation.error?.message}
          >
            <Button pending={props.asking} onClick={props.onAsk}>
              Try again
            </Button>
          </Row>
        </Section>
      </Show>
      <Show
        when={props.explanation.status === 'ready' && props.explanation.summary}
      >
        {(summary) => (
          <Section
            title="Why it failed"
            aside={writtenBy(props.explanation)}
            action={
              props.mayAsk && mayAskAgain(props.explanation, nowSeconds())
                ? {
                    verb: 'Explain again',
                    plain: true,
                    pending: props.asking,
                    onAct: props.onAsk,
                  }
                : undefined
            }
          >
            <Row
              wrap
              title={<Said text={summary()} />}
              meta={
                <Show when={props.explanation.cause}>
                  {(cause) => <Said text={cause()} />}
                </Show>
              }
            />
            <Show when={steps()}>
              {(all) => (
                <Row wrap title="To fix it" meta={<Said text={all()} />} />
              )}
            </Show>
          </Section>
        )}
      </Show>
    </>
  )
}

export function FailedTests(props: { results: BuildTestResultsResponse }) {
  const failed = () => failedTests(props.results)
  return (
    <Show when={failed().length > 0}>
      <Section
        title="Failed tests"
        count={props.results.summary?.failed}
        aside={unlisted(props.results)}
      >
        <For each={failed()} keyed={(test) => test.id}>
          {(test) => (
            <Row
              wrap
              state="bad"
              title={test().name}
              meta={
                <>
                  <Mono>{test().file}</Mono>
                  {test().said ? `\n${test().said}` : ''}
                </>
              }
            >
              {test().aside}
            </Row>
          )}
        </For>
      </Section>
    </Show>
  )
}
