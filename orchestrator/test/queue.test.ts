// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Queue, queueOrder, settledFiles } from '../src/queue.ts'
import { loadConfig } from '../src/config.ts'
import { Journal, readJournal } from '../src/journal.ts'
import { jobState, keptSnapshots } from '../../shared/src/jobState.ts'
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

test('deleting a job removes its folder, its deliverables and the scan the inbox took, never a live one', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-del-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig() })
  const taken = join(root, 'inbox', 'taken')
  mkdirSync(taken, { recursive: true })
  const scan = join(taken, 'part.stl')
  writeFileSync(scan, 'solid')
  const id = q.add(scan, 'part.stl')
  assert.throws(() => q.remove(id), /queued/)
  new Journal(join(root, 'jobs', id, 'journal.jsonl')).append('job.failed', { error: 'x', durationMs: 0 })
  mkdirSync(join(root, 'outbox', id), { recursive: true })
  q.remove(id)
  assert.deepEqual([existsSync(join(root, 'jobs', id)), existsSync(join(root, 'outbox', id)), existsSync(scan)], [false, false, false])
})

test('only a result that needs review is approved, and it is then done', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-review-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig() })
  writeFileSync(join(root, 'part.stl'), 'solid')
  const id = q.add(join(root, 'part.stl'), 'part.stl')
  const path = join(root, 'jobs', id, 'journal.jsonl')
  assert.throws(() => q.approve(id), /queued/)
  new Journal(path).append('job.finished', { status: 'needs_review', step: 's.step', project: 'p.json', durationMs: 1, reason: 'criteria not met' })
  q.approve(id, 'review-rid-1')
  const s = jobState(readJournal(path))
  assert.deepEqual([s.status, s.endReason, s.rids.has('review-rid-1')], ['done', 'approved', true])
  assert.throws(() => q.approve(id), /done/, 'once only')
})

test('an earlier snapshot with its STEP and project becomes the result of an ended job', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-choose-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig() })
  writeFileSync(join(root, 'part.stl'), 'solid')
  const id = q.add(join(root, 'part.stl'), 'part.stl')
  const journal = new Journal(join(root, 'jobs', id, 'journal.jsonl'))
  const file = (name: string) => (writeFileSync(join(root, name), 'x'), join(root, name))
  const snap = (n: number, step: string | null, project: string | null) =>
    journal.append('snapshot.created', { n, afterTool: 'checkpoint', dir: root, model: null, step, project, features: null, metrics: null, scanPose: null })
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  snap(1, file('s1.step'), file('p1.scanruler'))
  snap(2, file('s2.step'), null)
  // A later snapshot with its own folder in the job: dropped by the choice, its folder deleted.
  const later = join(root, 'jobs', id, 'snapshots', '3')
  mkdirSync(later, { recursive: true })
  journal.append('snapshot.created', { n: 3, afterTool: 'x', dir: later, model: null, step: null, project: null, features: null, metrics: null, scanPose: null })
  assert.throws(() => q.choose(id, 1), /running: stop it first/)
  journal.append('job.finished', { status: 'needs_review', step: 'last.step', project: 'last.scanruler', durationMs: 1, reason: 'stopped by the person' })
  assert.throws(() => q.choose(id, 2), /no STEP and project/)
  assert.throws(() => q.choose(id, 9), /no snapshot 9/)
  q.choose(id, 1, 'choose-rid-1')
  const s = jobState(journal.events())
  assert.deepEqual([s.status, s.endReason, s.chosenSnapshot, s.lastResult, s.rids.has('choose-rid-1')], ['done', 'approved', 1, { step: join(root, 's1.step'), project: join(root, 'p1.scanruler') }, true])
  assert.deepEqual(keptSnapshots(journal.events()).map((e) => e.data.n), [1], 'the later snapshots leave the history')
  assert.ok(!existsSync(later), 'and their folders go')
  assert.ok(existsSync(join(root, 's2.step')), 'a file outside the job’s snapshots is never deleted')
  // A pass after the choice adds snapshots that stay, past a cut made before them.
  snap(4, null, null)
  assert.deepEqual(keptSnapshots(journal.events()).map((e) => e.data.n), [1, 4])
})
