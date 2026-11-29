// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/useJournal.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { queueChange, type JobSummary } from './useJournal.ts'

const job = (jobId: string, status: string, position: number | null) => ({ jobId, status, position, endReason: null }) as JobSummary
const jobs = [job('a', 'queued', 0), job('b', 'queued', 1), job('c', 'queued', 2), job('d', 'done', null)]
const view = (js: JobSummary[]) => js.map((j) => `${j.jobId}:${j.status}:${j.position}`).join(' ')

test('queue actions show on the list as the server will make them', () => {
  assert.equal(view(queueChange({ action: 'move', jobId: 'c', to: 0 })(jobs)), 'a:queued:1 b:queued:2 c:queued:0 d:done:null')
  assert.equal(view(queueChange({ action: 'cancel', jobId: 'a' })(jobs)), 'a:failed:null b:queued:0 c:queued:1 d:done:null')
  assert.equal(view(queueChange({ action: 'requeue', jobId: 'd' })(jobs)), 'a:queued:0 b:queued:1 c:queued:2 d:queued:3')
  assert.equal(view(queueChange({ action: 'delete', jobId: 'd' })(jobs)), 'a:queued:0 b:queued:1 c:queued:2')
  // A running job's cancel changes nothing here; the original list is never touched.
  assert.equal(view(queueChange({ action: 'cancel', jobId: 'd' })(jobs)), view(jobs))
})
