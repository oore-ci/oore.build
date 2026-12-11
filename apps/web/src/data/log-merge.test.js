import assert from 'node:assert/strict'
import { test } from 'bun:test'

import { createLogFrameBatcher, mergeBuildLogChunks } from './log-merge'

const chunk = (sequence, content, stream = 'stdout') => ({
  sequence,
  content,
  stream,
})

test('mergeBuildLogChunks orders out-of-order chunks, suppresses identical duplicates, and updates edits', () => {
  const index = new Map()
  const initial = mergeBuildLogChunks([], index, [
    chunk(3, 'third'),
    chunk(1, 'first'),
    chunk(2, 'second'),
  ])
  assert.equal(initial.changed, true)
  assert.equal(initial.lastSequence, 3)
  assert.deepEqual(
    initial.logs.map((entry) => [entry.sequence, entry.content]),
    [
      [1, 'first'],
      [2, 'second'],
      [3, 'third'],
    ],
  )

  const duplicate = mergeBuildLogChunks(initial.logs, index, [
    chunk(2, 'second'),
  ])
  assert.equal(duplicate.changed, false)
  assert.equal(duplicate.logs, initial.logs)
  assert.equal(duplicate.lastSequence, 3)

  const updated = mergeBuildLogChunks(initial.logs, index, [
    chunk(2, 'second-edited', 'stderr'),
    chunk(4, 'fourth'),
  ])
  assert.equal(updated.changed, true)
  assert.equal(updated.lastSequence, 4)
  assert.deepEqual(
    updated.logs.map((entry) => [entry.sequence, entry.stream, entry.content]),
    [
      [1, 'stdout', 'first'],
      [2, 'stderr', 'second-edited'],
      [3, 'stdout', 'third'],
      [4, 'stdout', 'fourth'],
    ],
  )

  const empty = mergeBuildLogChunks([], new Map(), [])
  assert.equal(empty.changed, false)
  assert.equal(empty.lastSequence, -1)
})

test('createLogFrameBatcher coalesces chunks per frame and supports flush and cancel', () => {
  const scheduled = new Map()
  const cancelled = []
  const flushes = []
  let nextHandle = 1

  const batcher = createLogFrameBatcher(
    (chunks) => flushes.push(chunks.map((entry) => entry.sequence)),
    (callback) => {
      const handle = nextHandle++
      scheduled.set(handle, callback)
      return handle
    },
    (handle) => {
      cancelled.push(handle)
      scheduled.delete(handle)
    },
  )

  batcher.enqueue(chunk(1, 'a'))
  batcher.enqueue(chunk(2, 'b'))
  assert.equal(scheduled.size, 1)

  const firstFrame = scheduled.get(1)
  scheduled.delete(1)
  firstFrame()
  assert.deepEqual(flushes, [[1, 2]])

  // Calling flush early clears the pending frame without double-flushing.
  batcher.enqueue(chunk(3, 'c'))
  batcher.enqueue(chunk(4, 'd'))
  batcher.flush()
  assert.deepEqual(flushes, [
    [1, 2],
    [3, 4],
  ])
  assert.deepEqual(cancelled, [2])
  batcher.flush()
  assert.equal(flushes.length, 2)

  // Cancelling drops buffered chunks and clears the scheduled callback.
  batcher.enqueue(chunk(5, 'e'))
  batcher.cancel()
  assert.deepEqual(cancelled, [2, 3])
  batcher.flush()
  assert.equal(flushes.length, 2)
})
