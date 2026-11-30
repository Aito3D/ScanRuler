// SPDX-License-Identifier: AGPL-3.0-only
// Second audit: job ownership at creation, queue holds and credit fallback, notes after the end, the window's
// live list, served paths, the report of the latest run, inbox bytes, the shared journal cache, the planner's cost.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { WebSocket } from 'ws'
import { Journal, cachedDerived, applyEvent, jobState, readJournal } from '../src/journal.ts'
import { completeLines, parseRequest, watchInbox } from '../src/inbox.ts'
import { createJob, recoverJob, startQueuedJob, startedAt } from '../src/run.ts'
import { Queue, notesAfterEnd } from '../src/queue.ts'
import { loadConfig } from '../src/config.ts'
import { startPilotServer } from '../src/pilot-server.ts'
import { reportData } from '../src/report.ts'
import { runPlanner } from '../src/agent.ts'

const NO_LOCAL = '/nonexistent/eitri/config.local.json'
const tmp = (p: string) => mkdtempSync(join(tmpdir(), `eitri-${p}-`))
const opts = (root: string) => ({ agent: 'mock' as const, auth: 'subscription' as const, root, config: loadConfig(NO_LOCAL), pollMs: 20 })

test('a job eitri run creates says it owns it before it is queued; a serve neither starts nor fails it', async () => {
  const root = tmp('owned')
  writeFileSync(join(root, 's.stl'), 'solid')
  const own = createJob(join(root, 's.stl'), root, undefined, undefined, true)
  const runtime = JSON.parse(readFileSync(join(root, 'jobs', own, 'runtime.json'), 'utf8'))
  assert.equal(runtime.pid, process.pid, 'runtime.json written with the job')
  // The same job seen from a serve: owned by another live process (here, the test runner's parent).
  const jobId = createJob(join(root, 's.stl'), root)
  writeFileSync(join(root, 'jobs', jobId, 'runtime.json'), JSON.stringify({ pid: process.ppid, start: startedAt(process.ppid) }))
  await assert.rejects(startQueuedJob(jobId, opts(root)), /run by process/)
  writeFileSync(join(root, 'jobs', own, 'runtime.json'), JSON.stringify({ pid: process.ppid, start: startedAt(process.ppid) }))
  const q = new Queue(opts(root))
  q.start()
  await new Promise((r) => setTimeout(r, 300))
  await q.stop()
  for (const id of [own, jobId]) assert.equal(jobState(readJournal(join(root, 'jobs', id, 'journal.jsonl'))).status, 'queued', id)
})

test('a mistyped job id is refused and leaves no folder behind', async () => {
  const root = tmp('typo')
  await assert.rejects(recoverJob('nosuchjob', opts(root)), /No journal/)
  await assert.rejects(startQueuedJob('nosuchjob', opts(root)), /No journal/)
  assert.equal(existsSync(join(root, 'jobs', 'nosuchjob')), false)
  await assert.rejects(recoverJob('..', opts(root)), /Not a job id/)
})

test('re-queueing or cancelling a held job takes it out of queue.json', () => {
  const root = tmp('held')
  writeFileSync(join(root, 's.stl'), 'solid')
  const q = new Queue(opts(root))
  const [a, b] = [q.add(join(root, 's.stl')), q.add(join(root, 's.stl'))]
  q.hold(a)
  q.hold(b)
  q.cancel(b)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'jobs', 'queue.json'), 'utf8')).held, [a])
  new Journal(join(root, 'jobs', a, 'journal.jsonl')).append('job.failed', { error: 'x', durationMs: 0 })
  q.held.add(a)
  q.requeue(a)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'jobs', 'queue.json'), 'utf8')).held, [])
})

test('the credit fallback is cleared by a resume and by the billing, and the window sees it', async () => {
  const root = tmp('fallback')
  const q = new Queue(opts(root))
  q.authOverride = 'subscription'
  q.resume()
  assert.equal(q.authOverride, null)
  q.authOverride = 'subscription'
  const pilot = await startPilotServer({ root, port: 0, queue: q })
  try {
    assert.equal(((await (await fetch(`${pilot.url}api/billing`)).json()) as { override: string | null }).override, 'subscription')
    const r = await fetch(`${pilot.url}api/billing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ balanceUsd: 50 }) })
    assert.equal(((await r.json()) as { override: string | null }).override, null)
    assert.equal(q.authOverride, null)
  } finally {
    await pilot.close()
  }
})

test('a note journalled after the run ended asks for a correction; one before, or applied, does not', () => {
  const root = tmp('late-note')
  const j = new Journal(join(root, 'jobs', 'j', 'journal.jsonl'))
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('note.created', { noteId: 'early-note', text: 'a', priority: 'correction', anchor: { kind: 'part' } })
  j.append('job.finished', { status: 'needs_review', step: '/o/s.step', project: '/o/s.scanruler', durationMs: 1 })
  assert.equal(notesAfterEnd(root, 'j'), false, 'pending, but taken in before the end')
  j.append('note.created', { noteId: 'late-note1', text: 'b', priority: 'correction', anchor: { kind: 'part' } })
  assert.equal(notesAfterEnd(root, 'j'), true)
  j.append('job.queued', { reason: 'notes on the result', mode: 'correction' })
  assert.equal(notesAfterEnd(root, 'j'), false, 'queued already')
})

test('a window that opens does not swallow a change the windows already open have not had', async () => {
  const root = tmp('live')
  const pilot = await startPilotServer({ root, port: 0 })
  const open = (onJobs: (ids: string[]) => void) =>
    new Promise<WebSocket>((done) => {
      const s = new WebSocket(`${pilot.url.replace('http', 'ws')}ws?live=1`)
      s.on('message', (m) => {
        const msg = JSON.parse(String(m))
        if (msg.type === 'jobs') onJobs(msg.data.map((x: { jobId: string }) => x.jobId))
      })
      s.on('open', () => done(s))
    })
  let seenByA: string[] = []
  const a = await open((ids) => (seenByA = ids))
  try {
    await new Promise((r) => setTimeout(r, 100))
    new Journal(join(root, 'jobs', 'new-job', 'journal.jsonl')).append('job.created', { jobId: 'new-job', scan: '/s.stl', units: 'mm' })
    const b = await open(() => {})
    await new Promise((r) => setTimeout(r, 1500))
    assert.deepEqual(seenByA, ['new-job'])
    b.close()
  } finally {
    a.close()
    await pilot.close()
  }
})

test('the window serves a result only from the job folder or its deliverables', async () => {
  const root = tmp('served')
  const outside = join(tmp('elsewhere'), 'secret.step')
  writeFileSync(outside, 'secret')
  const j = new Journal(join(root, 'jobs', 'j', 'journal.jsonl'))
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('job.finished', { status: 'done', step: outside, project: outside, durationMs: 1 })
  writeFileSync(join(dirname(outside), 'report.md'), 'secret')
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    assert.equal((await fetch(`${pilot.url}api/jobs/j/model.step`)).status, 404)
    assert.equal((await fetch(`${pilot.url}api/jobs/j/report.md`)).status, 404)
    mkdirSync(join(root, 'outbox', 'j'), { recursive: true })
    const own = join(root, 'outbox', 'j', 's.step')
    writeFileSync(own, 'step')
    writeFileSync(join(root, 'outbox', 'j', 'report.md'), '# report')
    j.append('job.queued', { reason: 'x', mode: 'fresh' })
    j.append('job.started', { mode: 'fresh', attempt: 2 })
    j.append('job.finished', { status: 'done', step: own, project: own, durationMs: 1 })
    assert.equal(await (await fetch(`${pilot.url}api/jobs/j/model.step`)).text(), 'step')
    assert.equal(await (await fetch(`${pilot.url}api/jobs/j/report.md`)).text(), '# report')
  } finally {
    await pilot.close()
  }
})

test('the report counts the budgets, corrections, questions and usage of the latest run only', () => {
  const ev = (seq: number, type: string, data: object) => ({ seq, ts: 't', type, data })
  const usage = { input_tokens: 10, output_tokens: 5 }
  const events = [
    ev(1, 'job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' }),
    ev(2, 'job.started', { mode: 'fresh', attempt: 1 }),
    ev(3, 'budget.exceeded', { what: 'turns', used: 10, limit: 10 }),
    ev(4, 'question.opened', { question: 'q', assumption: 'a' }),
    ev(5, 'usage.recorded', { usage, turn: 1 }),
    ev(6, 'job.finished', { status: 'needs_review', step: '/o/s.step', project: '/o/s.p', durationMs: 1 }),
    ev(7, 'job.queued', { reason: 'x', mode: 'correction' }),
    ev(8, 'job.started', { mode: 'correction', attempt: 2 }),
    ev(9, 'usage.recorded', { usage, turn: 1 }),
    ev(10, 'job.finished', { status: 'done', step: '/o/s.step', project: '/o/s.p', durationMs: 1 }),
  ] as never
  const d = reportData(events, loadConfig(NO_LOCAL))
  assert.deepEqual(d.budgets, [])
  assert.deepEqual(d.questions, [])
  assert.equal(d.usage.turns, 1)
  assert.equal(d.usage.output, 5)
})

test('a request split inside a multibyte character arrives whole', async () => {
  const [lines, rest] = completeLines(Buffer.from('a\nb'))
  assert.deepEqual([lines, String(rest)], [['a'], 'b'])
  const dir = tmp('utf8')
  const inbox = join(dir, 'inbox.jsonl')
  const journal = new Journal(join(dir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  const line = Buffer.from(`${JSON.stringify({ ...parseRequest({ type: 'note', text: 'Ø10 trou décalé', priority: 'info' }), ts: 't' })}\n`)
  const cut = line.indexOf(Buffer.from('Ø')) + 1
  writeFileSync(inbox, line.subarray(0, cut))
  const stop = watchInbox(inbox, journal, live, 10)
  await new Promise((r) => setTimeout(r, 50))
  appendFileSync(inbox, line.subarray(cut))
  await new Promise((r) => setTimeout(r, 50))
  stop()
  assert.deepEqual(live.notes.map((n) => n.text), ['Ø10 trou décalé'])
})

test('values derived from a journal are worked out once per change of the file', () => {
  const path = join(tmp('derived'), 'journal.jsonl')
  const j = new Journal(path)
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  let made = 0
  const count = () => cachedDerived(path, 'n', (events) => (made++, events.length))
  assert.equal(count(), 1)
  assert.equal(count(), 1)
  assert.equal(made, 1)
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  assert.equal(count(), 2)
  assert.equal(made, 2)
})

test('the planner reports what its call cost', async () => {
  const bin = tmp('fake-claude')
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho '{"result":"{}","usage":{"input_tokens":3,"output_tokens":2},"total_cost_usd":0.042}'\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  try {
    const r = await runPlanner({ systemPrompt: 's', input: 'i', cwd: bin, auth: 'subscription', timeoutMs: 10_000 })
    assert.equal(r.costUsd, 0.042)
  } finally {
    process.env.PATH = path
  }
})
