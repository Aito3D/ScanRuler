// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/useJournal.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeJobs, queueChange, sendEvent, type JobSummary } from './useJournal.ts'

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

test('a move to the end or to its own place, a cancel and a requeue, as the server will order them', () => {
  assert.equal(view(queueChange({ action: 'move', jobId: 'a', to: 2 })(jobs)), 'a:queued:2 b:queued:0 c:queued:1 d:done:null')
  // Past the end is the end.
  assert.equal(view(queueChange({ action: 'move', jobId: 'a', to: 99 })(jobs)), 'a:queued:2 b:queued:0 c:queued:1 d:done:null')
  assert.equal(view(queueChange({ action: 'move', jobId: 'b', to: 1 })(jobs)), view(jobs))
  const cancelled = queueChange({ action: 'cancel', jobId: 'b' })(jobs).find((j) => j.jobId === 'b')!
  assert.deepEqual([cancelled.status, cancelled.endReason, cancelled.position], ['failed', 'cancelled by the person', null])
  const failed = [job('a', 'queued', 0), { ...job('f', 'failed', null), endReason: 'budget' }]
  const back = queueChange({ action: 'requeue', jobId: 'f' })(failed).find((j) => j.jobId === 'f')!
  assert.deepEqual([back.status, back.endReason, back.position], ['queued', null, 1])
})

test('jobs a change leaves in place are the same objects, so their rows need not redraw', () => {
  const out = queueChange({ action: 'move', jobId: 'c', to: 1 })(jobs)
  assert.equal(out[0], jobs[0], 'a kept its place')
  assert.equal(out[3], jobs[3], 'd is not queued')
  assert.notEqual(out[1], jobs[1])
  // An unknown job changes nothing.
  assert.deepEqual(queueChange({ action: 'delete', jobId: 'zz' })(jobs), jobs)
  assert.deepEqual(queueChange({ action: 'cancel', jobId: 'zz' })(jobs), jobs)
})

test('an optimistic change answers what its request answered', async () => {
  assert.equal(await sendEvent('j', 'r1', 'note.created', { noteId: 'r1', text: 'x', priority: 'info', anchor: null } as never, async () => null), null)
  assert.equal(await sendEvent('j', 'r2', 'note.created', { noteId: 'r2', text: 'x', priority: 'info', anchor: null } as never, async () => 'refused'), 'refused')
  const order: string[] = []
  assert.equal(await changeJobs((js) => (order.push('change'), js), async () => (order.push('request'), 'nope')), 'nope')
  assert.equal(await changeJobs((js) => js, async () => null), null)
  assert.deepEqual(order, ['request'], 'with no list shown, the change is never applied')
})

test('hold and release show at once, the job keeping its place', () => {
  const held = queueChange({ action: 'hold', jobId: 'b' })(jobs)
  assert.deepEqual([held.find((j) => j.jobId === 'b')!.held, view(held)], [true, view(jobs)])
  assert.equal(queueChange({ action: 'release', jobId: 'b' })(held).find((j) => j.jobId === 'b')!.held, false)
})
