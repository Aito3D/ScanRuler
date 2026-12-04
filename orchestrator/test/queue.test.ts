// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Queue, queueOrder, settledFiles, USAGE_LIMIT_PAUSE } from '../src/queue.ts'
import { loadConfig, saveSettings } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'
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
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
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
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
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

test('an earlier snapshot with its STEP and project becomes the result of an ended job', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-choose-'))
  const rebuilt: number[] = []
  const rebuild = async (_: unknown, n: number) => (rebuilt.push(n), join(root, `rebuilt-${n}.scanruler`))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL), rebuild })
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
  await assert.rejects(q.choose(id, 1), /running: stop it first/)
  journal.append('job.finished', { status: 'needs_review', step: 'last.step', project: 'last.scanruler', durationMs: 1, reason: 'stopped by the person' })
  await assert.rejects(q.choose(id, 3), /no STEP saved/)
  await assert.rejects(q.choose(id, 9), /no snapshot 9/)
  assert.deepEqual(rebuilt, [], 'nothing rebuilt for a refused choice')
  await q.choose(id, 1, 'choose-rid-1')
  assert.deepEqual(rebuilt, [], 'a snapshot with its project is taken as it is')
  const s = jobState(journal.events())
  assert.deepEqual([s.status, s.endReason, s.chosenSnapshot, s.lastResult, s.rids.has('choose-rid-1')], ['done', 'approved', 1, { step: join(root, 's1.step'), project: join(root, 'p1.scanruler') }, true])
  assert.deepEqual(keptSnapshots(journal.events()).map((e) => e.data.n), [1], 'the later snapshots leave the history')
  assert.ok(!existsSync(later), 'and their folders go')
  assert.ok(existsSync(join(root, 's2.step')), 'a file outside the job’s snapshots is never deleted')
  // A pass after the choice adds snapshots that stay, past a cut made before them.
  snap(4, null, null)
  assert.deepEqual(keptSnapshots(journal.events()).map((e) => e.data.n), [1, 4])
})

test('a snapshot with a STEP but no project kept has its project made again, then becomes the result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-choose-rebuild-'))
  const rebuild = async (_: unknown, n: number) => join(root, `rebuilt-${n}.scanruler`)
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL), rebuild })
  writeFileSync(join(root, 'part.stl'), 'solid')
  const id = q.add(join(root, 'part.stl'), 'part.stl')
  const journal = new Journal(join(root, 'jobs', id, 'journal.jsonl'))
  writeFileSync(join(root, 's2.step'), 'x')
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  journal.append('snapshot.created', { n: 2, afterTool: 'x', dir: root, model: null, step: join(root, 's2.step'), project: join(root, 'gone.scanruler'), features: null, metrics: null, scanPose: null })
  journal.append('job.finished', { status: 'needs_review', step: 'last.step', project: 'last.scanruler', durationMs: 1, reason: 'stopped by the person' })
  await q.choose(id, 2)
  assert.deepEqual(jobState(journal.events()).lastResult, { step: join(root, 's2.step'), project: join(root, 'rebuilt-2.scanruler') })
})

test('a queued job put on hold keeps its place, is kept in queue.json, and only a queued job is held', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-hold-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  writeFileSync(join(root, 'part.stl'), 'solid')
  const [a, b] = [q.add(join(root, 'part.stl')), q.add(join(root, 'part.stl'))]
  q.hold(a)
  assert.deepEqual(q.order(), [a, b], 'held, still in its place')
  assert.deepEqual([...new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) }).held], [a], 'kept across a restart')
  q.release(a)
  assert.equal(q.held.size, 0)
  new Journal(join(root, 'jobs', b, 'journal.jsonl')).append('job.failed', { error: 'x', durationMs: 0 })
  assert.throws(() => q.hold(b), /only a queued job/)
})

test('a paused job does not hold one of the parallel slots', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-slots-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  writeFileSync(join(root, 'part.stl'), 'solid')
  const [a, b] = [q.add(join(root, 'part.stl')), q.add(join(root, 'part.stl'))]
  for (const id of [a, b]) new Journal(join(root, 'jobs', id, 'journal.jsonl')).append('job.started', { mode: 'fresh', attempt: 1 })
  const running = (q as unknown as { running: Map<string, Promise<void>> }).running
  running.set(a, new Promise(() => {}))
  running.set(b, new Promise(() => {}))
  assert.equal(q.busy, 2)
  new Journal(join(root, 'jobs', a, 'journal.jsonl')).append('job.paused', {})
  assert.equal(q.busy, 1, 'the paused run leaves its slot to the next job')
  new Journal(join(root, 'jobs', a, 'journal.jsonl')).append('job.resumed', {})
  assert.equal(q.busy, 2)
})

test('settings are checked, written over config.local.json and applied to the running config', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'eitri-settings-')), 'config.local.json')
  writeFileSync(path, JSON.stringify({ pricing: { currency: 'EUR', models: {} } }))
  const c = loadConfig(NO_LOCAL)
  const before = c.budgets
  const s = saveSettings(c, { maxParallel: 3, model: c.agent.models[0].id, budgets: { ...before, maxAgentTurns: 80 } }, path)
  assert.deepEqual([s.maxParallel, c.queue.maxParallel, c.budgets.maxAgentTurns, s.model], [3, 3, 80, c.agent.models[0].id])
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  assert.deepEqual([saved.pricing.currency, saved.queue.maxParallel, saved.budgets.maxAgentTurns], ['EUR', 3, 80], 'what was there stays')
  assert.equal(saveSettings(c, { model: null }, path).model, null, 'null: the CLI default')
  assert.throws(() => saveSettings(c, { maxParallel: 0 }, path), /maxParallel/)
  assert.throws(() => saveSettings(c, { model: 'nope' }, path), /no model/)
  assert.throws(() => saveSettings(c, { defaultProfile: 'nope' }, path), /defaultProfile/)
  assert.equal(c.queue.maxParallel, 3, 'a refused save changes nothing')
})

test('a second queue on the same jobs refuses to start while the first one lives', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-lock-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, pollMs: 50, config: loadConfig(NO_LOCAL) })
  q.start()
  // pid 1 (launchd/init) is always alive: it stands for another eitri serve.
  writeFileSync(join(root, 'jobs', 'serve.lock'), '1')
  assert.throws(() => new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) }).start(), /another eitri serve \(pid 1\)/)
  writeFileSync(join(root, 'jobs', 'serve.lock'), String(process.pid))
  await q.stop()
  assert.equal(existsSync(join(root, 'jobs', 'serve.lock')), false)
  writeFileSync(join(root, 'jobs', 'serve.lock'), String(spawnSync(process.execPath, ['-e', '']).pid))
  const again = new Queue({ agent: 'mock', auth: 'subscription', root, pollMs: 50, config: loadConfig(NO_LOCAL) })
  again.start()
  await again.stop()
})

test('a paused job whose resume waits for a slot holds it: no queued job takes it first', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-slots-'))
  const config = loadConfig(NO_LOCAL)
  config.queue.maxParallel = 1
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config })
  const a = new Journal(join(root, 'jobs', 'a', 'journal.jsonl'))
  a.append('job.created', { jobId: 'a', scan: '/a.stl', units: 'mm' })
  a.append('job.started', { mode: 'fresh', attempt: 1 })
  a.append('job.paused', {})
  const inside = q as unknown as { running: Map<string, Promise<void>>; slotFree(): boolean }
  inside.running.set('a', new Promise(() => {}))
  assert.equal(inside.slotFree(), true, 'paused: its slot goes to the next job')
  a.append('job.resume_waiting', { rid: 'resume-rid-1' })
  assert.equal(inside.slotFree(), false, 'its resume waits: the slot is its own')
  a.append('job.resumed', { rid: 'resume-rid-1' })
  assert.equal(inside.slotFree(), false, 'running')
})

test('a queue paused for API credit still starts a job billed to the subscription', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-credit-'))
  const config = loadConfig(NO_LOCAL)
  config.auth.mode = 'api_key'
  config.auth.queueMode = null
  const q = new Queue({ agent: 'mock', auth: 'api_key', root, config })
  const job = (id: string, auth?: 'subscription' | 'api_key') => {
    const j = new Journal(join(root, 'jobs', id, 'journal.jsonl'))
    j.append('job.created', { jobId: id, scan: '/s.stl', units: 'mm' })
    if (auth) j.append('job.agent_set', { model: null, auth })
  }
  job('key', 'api_key')
  job('sub', 'subscription')
  job('default')
  const billable = (id: string) => (q as unknown as { billable(id: string): boolean }).billable(id)
  assert.deepEqual(['key', 'sub', 'default'].map(billable), [true, true, true], 'not paused: all')
  q.pause('API credit exhausted')
  assert.deepEqual(['key', 'sub', 'default'].map(billable), [false, true, false], 'the key ran dry: only the subscription job')
  q.pause(USAGE_LIMIT_PAUSE)
  assert.deepEqual(['key', 'sub', 'default'].map(billable), [false, false, false], 'the subscription reached its limit: none')
})

test('at start the queue sweeps what a crash left in inbox/taken/ that no job names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-sweep-'))
  const taken = join(root, 'inbox', 'taken')
  mkdirSync(taken, { recursive: true })
  const path = (n: string) => join(taken, n)
  writeFileSync(path('20260101T000000-reserved.stl'), '')
  writeFileSync(path('.20260101T000000-cut.stl.part'), 'half')
  writeFileSync(path('20260101T000000-empty-of-a-job.stl'), '')
  writeFileSync(path('20260101T000000-scan.stl'), 'solid')
  new Journal(join(root, 'jobs', 'j', 'journal.jsonl')).append('job.created', { jobId: 'j', scan: path('20260101T000000-empty-of-a-job.stl'), units: 'mm' })
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, pollMs: 50, config: loadConfig(NO_LOCAL) })
  q.held.add('j')
  q.start()
  await q.stop()
  assert.equal(existsSync(path('20260101T000000-reserved.stl')), false)
  assert.equal(existsSync(path('.20260101T000000-cut.stl.part')), false)
  assert.equal(existsSync(path('20260101T000000-empty-of-a-job.stl')), true, 'a job names it')
  assert.equal(existsSync(path('20260101T000000-scan.stl')), true, 'a scan with bytes is never swept')
})

test('restart from the scan: an ended job at once; a running one stopped, then queued with its new settings once it has ended', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-restart-q-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  const make = (id: string, ...events: [string, object][]) => {
    const j = new Journal(join(root, 'jobs', id, 'journal.jsonl'))
    j.append('job.created', { jobId: id, scan: '/s.stl', units: 'mm' })
    for (const [type, data] of events) j.append(type as any, data as any)
    return () => readJournal(join(root, 'jobs', id, 'journal.jsonl'))
  }
  const ended = make('ended', ['job.failed', { error: 'x', durationMs: 1 }])
  q.restart('ended', { profile: 'fonderie', brief: '  clamp  ' })
  assert.equal(jobState(ended()).status, 'queued')
  assert.equal(jobState(ended()).profile, 'fonderie')
  assert.equal(jobState(ended()).brief, 'clamp')

  // Paused with no process left (a serve restarted under it): nothing to stop, it is queued at once.
  const paused = make('paused', ['job.started', { mode: 'fresh', attempt: 1 }], ['job.paused', {}])
  q.restart('paused', {})
  assert.deepEqual(paused().slice(-3).map((e) => e.type), ['job.restart_requested', 'job.failed', 'job.queued'])
  assert.equal(jobState(paused()).restartRequested, null, 'done with once queued')

  const running = make('running', ['job.started', { mode: 'fresh', attempt: 1 }])
  ;(q as any).running.set('running', new Promise(() => {}))
  q.restart('running', { agentSet: true, model: 'claude-sonnet-5-5', auth: null })
  assert.match(readFileSync(join(root, 'jobs', 'running', 'inbox.jsonl'), 'utf8'), /"type":"stop"/)
  assert.equal(jobState(running()).status, 'running', 'its settings wait: a new model mid-run would switch the agent')
  assert.equal(jobState(running()).agentModel ?? null, null)
  new Journal(join(root, 'jobs', 'running', 'journal.jsonl')).append('job.finished', { status: 'needs_review', step: 's.step', project: 'p.scanruler', durationMs: 1, reason: 'stopped by the person' })
  assert.equal((q as any).restartIfAsked('running'), true)
  assert.equal(jobState(running()).status, 'queued')
  assert.equal(jobState(running()).agentModel, 'claude-sonnet-5-5')
  assert.throws(() => q.restart('running'), /queued already/)
})
