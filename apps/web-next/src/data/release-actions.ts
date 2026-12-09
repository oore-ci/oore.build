// Doing something to a release. The daemon says which actions it allows;
// each one is a request with the same shape.
import type { ReleaseAction } from '@oore/client/models'
import {
  approveRelease,
  attachScheduleRelease,
  completeRelease,
  detachScheduleRelease,
  haltRelease,
  markRejectedRelease,
  markSentForReviewRelease,
  pauseRelease,
  pullFromReviewRelease,
  raiseRelease,
  releaseNowRelease,
  resubmitRelease,
  resumeRelease,
  retryRelease,
} from '@oore/client/operations'
import { useMutation } from '@tanstack/solid-query'
import { client } from './client'
import { refresh } from './refresh'

const SEND = {
  approve: approveRelease,
  attach_schedule: attachScheduleRelease,
  complete: completeRelease,
  detach_schedule: detachScheduleRelease,
  halt: haltRelease,
  mark_rejected: markRejectedRelease,
  mark_sent_for_review: markSentForReviewRelease,
  pause: pauseRelease,
  pull_from_review: pullFromReviewRelease,
  raise: raiseRelease,
  release_now: releaseNowRelease,
  resubmit: resubmitRelease,
  resume: resumeRelease,
  retry: retryRelease,
} satisfies Record<ReleaseAction, unknown>

export function useReleaseAction(releaseId: () => string) {
  return useMutation(() => ({
    mutationFn: (sent: {
      action: ReleaseAction
      /** The share of users a raised rollout reaches, from 0 to 1. */
      fraction?: number
    }) =>
      SEND[sent.action]({
        client: client(),
        path: { release_id: releaseId() },
        body:
          sent.fraction === undefined ? undefined : { fraction: sent.fraction },
      }),
    onSuccess: () => refresh('Releases', 'Inbox'),
  }))
}
