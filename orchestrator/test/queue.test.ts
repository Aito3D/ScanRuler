// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { queueOrder, settledFiles } from '../src/queue.ts'
import { emptyJobState, type JobState } from '../src/journal.ts'

const job = (jobId: string, status: JobState['status']) => ({ jobId, state: { ...emptyJobState(), status } })

test('queue order: as arranged, then the rest by age; only queued jobs', () => {
  const jobs = [job('a', 'queued'), job('b', 'done'), job('c', 'queued'), job('d', 'queued'), job('e', 'running')]
  assert.deepEqual(queueOrder([], jobs), ['a', 'c', 'd'])
  assert.deepEqual(queueOrder(['d', 'b', 'gone'], jobs), ['d', 'a', 'c'])
})

test('a scan in the inbox is taken only once its size has held still', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-inbox-dir-'))
  const seen = new Map<string, { size: number; since: number }>()
  writeFileSync(join(dir, 'part.stl'), 'half')
  writeFileSync(join(dir, '.hidden.stl'), 'x')
  writeFileSync(join(dir, 'notes.txt'), 'x')
  writeFileSync(join(dir, 'empty.stl'), '')
  assert.deepEqual(settledFiles(dir, seen, 0), [])
  assert.deepEqual(settledFiles(dir, seen, 1500), [], 'not settled yet')
  writeFileSync(join(dir, 'part.stl'), 'half and the rest')
  assert.deepEqual(settledFiles(dir, seen, 2500), [], 'it grew: the clock starts again')
  assert.deepEqual(settledFiles(dir, seen, 4600), ['part.stl'])
})
