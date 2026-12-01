// SPDX-License-Identifier: AGPL-3.0-only
// Third audit: one seq per event whoever writes, a cancelled correction keeps its result, a lock left by a pid
// since reused, credit spent by a session under way, room given back on a done job.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal, jobState, readJournal } from '../src/journal.ts'
import { Queue } from '../src/queue.ts'
import { loadConfig } from '../src/config.ts'
import { apiSpendSince } from '../src/billing.ts'
import { pruneJob } from '../src/prune.ts'

const NO_LOCAL = '/nonexistent/eitri/config.local.json'
const tmp = (p: string) => mkdtempSync(join(tmpdir(), `eitri-${p}-`))
const opts = (root: string) => ({ agent: 'mock' as const, auth: 'subscription' as const, root, config: loadConfig(NO_LOCAL), pollMs: 20 })

test('two writers on one journal never give two events the same seq', () => {
  const path = join(tmp('seq'), 'journal.jsonl')
  const run = new Journal(path)
  run.append('job.created', { jobId: 'a', scan: '/s.stl', units: 'mm' })
  const queue = new Journal(path)
  queue.append('job.restart_requested', {})
  run.append('job.stop_requested', {})
  queue.append('progress.reported', { message: 'x' })
  assert.deepEqual(readJournal(path).map((e) => e.seq), [1, 2, 3, 4])
})

test('cancelling a queued correction pass leaves the job done with its result; one never run is failed', () => {
  const root = tmp('uncancel')
  writeFileSync(join(root, 's.stl'), 'solid')
  const q = new Queue(opts(root))
  const [a, b] = [q.add(join(root, 's.stl')), q.add(join(root, 's.stl'))]
  const path = join(root, 'jobs', a, 'journal.jsonl')
  const j = new Journal(path)
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('job.finished', { status: 'needs_review', step: '/a.step', project: '/a.scanruler', durationMs: 1, reason: 'criteria not met: place' })
  j.append('job.approved', {})
  q.requeue(a, 'correction', 'notes on the result')
  q.cancel(a)
  const s = jobState(readJournal(path))
  assert.deepEqual([s.status, s.endReason, s.lastResult?.step], ['done', 'approved', '/a.step'])
  q.cancel(b)
  assert.equal(jobState(readJournal(join(root, 'jobs', b, 'journal.jsonl'))).status, 'failed')
})

test('a serve.lock whose pid now belongs to another process is taken over', async () => {
  const root = tmp('lock')
  mkdirSync(join(root, 'jobs'))
  // Alive (the test runner's parent), but not started when the lock says its serve was.
  writeFileSync(join(root, 'jobs', 'serve.lock'), `${process.ppid} Thu Jan  1 00:00:00 1970`)
  const q = new Queue(opts(root))
  q.start()
  await q.stop()
})

test('a session under way when the balance was entered costs only its turns after', () => {
  const j = new Journal(join(tmp('split'), 'journal.jsonl'))
  const usage = { input_tokens: 1, output_tokens: 1 }
  j.append('job.started', { mode: 'fresh', attempt: 1, auth: 'api_key' })
  for (let i = 1; i <= 4; i++) j.append('usage.recorded', { usage, turn: i })
  j.append('usage.recorded', { usage, turn: 4, total: true, costUsd: 10 })
  const events = j.events().map((e, i) => ({ ...e, ts: `2026-01-01T00:00:0${i}Z` }))
  // Entered after the first of four turns.
  assert.equal(apiSpendSince(events, '2026-01-01T00:00:02Z'), 7.5)
  assert.equal(apiSpendSince(events, '2000-01-01'), 10)
})

test('a done job gives back its validation files and its snapshot projects, but each run\'s first and the last', () => {
  const dir = tmp('prune')
  const j = new Journal(join(dir, 'journal.jsonl'))
  const snap = (n: number) => {
    const d = join(dir, 'snapshots', String(n))
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'project.scanruler'), 'p')
    j.append('snapshot.created', { n, afterTool: 't', dir: d, model: null, project: join(d, 'project.scanruler'), features: [], metrics: null, scanPose: null })
  }
  mkdirSync(join(dir, 'validations', 'final-0'), { recursive: true })
  j.append('job.created', { jobId: 'a', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  ;[1, 2, 3].forEach(snap)
  j.append('job.started', { mode: 'correction', attempt: 2 })
  ;[4, 5, 6].forEach(snap)
  j.append('job.finished', { status: 'done', step: '/out/a.step', project: '/out/a.scanruler', durationMs: 1 })
  assert.equal(pruneJob(j, dir), 3)
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => existsSync(join(dir, 'snapshots', String(n), 'project.scanruler'))), [true, false, false, true, false, true])
  assert.deepEqual(j.events().filter((e) => e.type === 'snapshot.project_dropped').map((e) => (e.data as { n: number }).n), [2, 3, 5])
  assert.equal(existsSync(join(dir, 'validations')), false)
  assert.equal(pruneJob(j, dir), 0, 'a second time finds nothing left to drop')
})
