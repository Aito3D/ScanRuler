// SPDX-License-Identifier: AGPL-3.0-only
// An earlier snapshot taken as an ended job's result, end to end through the
// request parser, the job state, the queue and the pilot server; and the pilot
// server's other recent behaviour (HEAD, a journal read again once it changed,
// a change pushed to the live socket at once).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { appendRequest, parseRequest, watchInbox } from '../src/inbox.ts'
import { Journal, applyEvent, emptyJobState, jobState } from '../src/journal.ts'
import { Queue } from '../src/queue.ts'
import { loadConfig } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'
import { startPilotServer, type QueueControl } from '../src/pilot-server.ts'

test('a choose request needs a whole, non-negative snapshot number', () => {
  assert.deepEqual(parseRequest({ type: 'choose', n: 3, rid: 'choose-rid-1' }), { rid: 'choose-rid-1', type: 'choose', n: 3 })
  assert.equal((parseRequest({ type: 'choose', n: 0 }) as { n: number }).n, 0)
  for (const n of [-1, 1.5, '2', null, undefined, NaN, Infinity]) assert.throws(() => parseRequest({ type: 'choose', n }), /n: the snapshot/, String(n))
  assert.throws(() => parseRequest({ type: 'delete' }), /choose/, 'the error lists every type')
})

test('a choose or approve line in a job inbox is never journaled: only the queue writes those', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-choose-'))
  const journal = new Journal(join(dir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  appendRequest(join(dir, 'inbox.jsonl'), parseRequest({ type: 'choose', n: 1 }))
  appendRequest(join(dir, 'inbox.jsonl'), parseRequest({ type: 'approve' }))
  watchInbox(join(dir, 'inbox.jsonl'), journal, live)()
  assert.deepEqual(journal.events().map((e) => e.type), ['job.created', 'request.ignored', 'request.ignored'], 'only marked as ignored')
})

test('job state: a chosen snapshot is the result until a later run finishes', () => {
  const j = new Journal(join(mkdtempSync(join(tmpdir(), 'eitri-choose-')), 'journal.jsonl'))
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  j.append('job.finished', { status: 'needs_review', step: '/out/a.step', project: '/out/a.scanruler', durationMs: 1 })
  assert.equal(jobState(j.events()).chosenSnapshot, null)
  j.append('job.result_chosen', { n: 4, step: '/snap/4/model.step', project: '/snap/4/project.scanruler', rid: 'choose-rid-2' })
  let s = jobState(j.events())
  assert.deepEqual([s.chosenSnapshot, s.lastResult, s.status, s.rids.has('choose-rid-2')], [4, { step: '/snap/4/model.step', project: '/snap/4/project.scanruler' }, 'needs_review', true])
  j.append('job.queued', { reason: 'notes', mode: 'correction' })
  j.append('job.started', { mode: 'correction', attempt: 2 })
  assert.equal(jobState(j.events()).chosenSnapshot, 4, 'a correction pass starts from it')
  j.append('job.finished', { status: 'done', step: '/out/b.step', project: '/out/b.scanruler', durationMs: 1 })
  s = jobState(j.events())
  assert.deepEqual([s.chosenSnapshot, s.lastResult?.step], [null, '/out/b.step'])
})

test('each empty job state is its own', () => {
  const a = emptyJobState()
  a.rids.add('x')
  a.notes.push({} as never)
  const b = emptyJobState()
  assert.deepEqual([b.rids.size, b.notes.length, b.chosenSnapshot], [0, 0, null])
})

test('the queue will not choose for a job that has not run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-choose-'))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  writeFileSync(join(root, 'part.stl'), 'solid')
  const id = q.add(join(root, 'part.stl'), 'part.stl')
  await assert.rejects(q.choose(id, 1), /has not run/)
})

// The pilot server, over jobs on disk.
const root = mkdtempSync(join(tmpdir(), 'eitri-pilot-choose-'))
const jobsDir = join(root, 'jobs')
const ended = new Journal(join(jobsDir, 'ended', 'journal.jsonl'))
ended.append('job.created', { jobId: 'ended', scan: '/s.stl', units: 'mm' })
const outDir = join(root, 'outbox', 'ended')
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'part.step'), 'ISO-10303-21; final')
writeFileSync(join(outDir, 'report.md'), '# Rapport')
const snapDir = join(jobsDir, 'ended', 'snapshots', '2')
mkdirSync(snapDir, { recursive: true })
writeFileSync(join(snapDir, 'model.step'), 'ISO-10303-21; snapshot 2')

function fakeQueue(chosen: unknown[], fail?: string): QueueControl {
  return {
    order: () => [],
    move() {},
    cancel() {},
    requeue() {},
    restart() {},
    approve: (jobId) => chosen.push(['approve', jobId]),
    choose: async (jobId, n, rid) => {
      if (fail) throw new Error(fail)
      chosen.push([jobId, n, rid])
    },
    remove() {},
    setProfile() {},
    setAgent() {},
    setBrief() {},
    resume() {},
    add: () => 'x',
    takenPath: (n) => join(root, n),
    hold() {},
    release() {},
    held: new Set<string>(),
    paused: null,
  }
}

const control = (url: string, jobId: string, body: unknown) =>
  fetch(`${url}api/jobs/${jobId}/control`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(url).origin }, body: JSON.stringify(body) })

test('choose from the window: needs the queue, refused with the queue reason, otherwise passed on', async () => {
  const none = await startPilotServer({ root, port: 0 })
  try {
    assert.equal((await control(none.url, 'ended', { type: 'choose', n: 2 })).status, 503)
  } finally {
    await none.close()
  }
  const chosen: unknown[] = []
  const pilot = await startPilotServer({ root, port: 0, queue: fakeQueue(chosen) })
  try {
    const ok = await control(pilot.url, 'ended', { type: 'choose', n: 2, rid: 'choose-rid-3' })
    assert.equal(ok.status, 202)
    assert.deepEqual(await ok.json(), { rid: 'choose-rid-3' })
    assert.deepEqual(chosen, [['ended', 2, 'choose-rid-3']])
    assert.equal((await control(pilot.url, 'ended', { type: 'choose', n: -2 })).status, 400)
    assert.equal((await control(pilot.url, 'nosuch', { type: 'choose', n: 2 })).status, 404)
  } finally {
    await pilot.close()
  }
  const refusing = await startPilotServer({ root, port: 0, queue: fakeQueue([], 'no snapshot 9') })
  try {
    const r = await control(refusing.url, 'ended', { type: 'choose', n: 9 })
    assert.equal(r.status, 409)
    assert.deepEqual(await r.json(), { error: 'no snapshot 9' })
  } finally {
    await refusing.close()
  }
})

test('a journal that grows is read again: an approve refused while running is taken once the run ended', async () => {
  const j = new Journal(join(jobsDir, 'growing', 'journal.jsonl'))
  j.append('job.created', { jobId: 'growing', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  const chosen: unknown[] = []
  const pilot = await startPilotServer({ root, port: 0, queue: fakeQueue(chosen) })
  try {
    assert.equal((await control(pilot.url, 'growing', { type: 'approve' })).status, 409)
    j.append('job.finished', { status: 'needs_review', step: join(outDir, 'part.step'), project: join(outDir, 'p.scanruler'), durationMs: 1 })
    assert.equal((await control(pilot.url, 'growing', { type: 'approve' })).status, 202)
    assert.deepEqual(chosen, [['approve', 'growing']])
  } finally {
    await pilot.close()
  }
})

test('after a snapshot is chosen, model.step is the snapshot and report.md still the run own', async () => {
  ended.append('job.finished', { status: 'needs_review', step: join(outDir, 'part.step'), project: join(outDir, 'part.scanruler'), durationMs: 1 })
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    assert.equal(await (await fetch(`${pilot.url}api/jobs/ended/model.step`)).text(), 'ISO-10303-21; final')
    ended.append('job.result_chosen', { n: 2, step: join(snapDir, 'model.step'), project: join(snapDir, 'project.scanruler') })
    const step = await fetch(`${pilot.url}api/jobs/ended/model.step`)
    assert.equal(await step.text(), 'ISO-10303-21; snapshot 2')
    assert.match(step.headers.get('content-disposition') ?? '', /filename="model\.step"/)
    const report = await fetch(`${pilot.url}api/jobs/ended/report.md`)
    assert.equal(report.status, 200)
    assert.equal(await report.text(), '# Rapport')
  } finally {
    await pilot.close()
  }
})

test('HEAD answers the headers without the file; a known tag costs a 304', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const url = `${pilot.url}api/jobs/ended/snapshots/2/model.step`
  try {
    const head = await fetch(url, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String('ISO-10303-21; snapshot 2'.length))
    assert.equal(head.headers.get('content-type'), 'model/step')
    assert.match(head.headers.get('cache-control') ?? '', /immutable/)
    assert.equal(await head.text(), '')
    const tag = head.headers.get('etag')!
    const again = await fetch(url, { method: 'HEAD', headers: { 'if-none-match': tag } })
    assert.equal(again.status, 304)
    assert.equal(again.headers.get('etag'), tag)
    assert.equal((await fetch(url, { method: 'DELETE' })).status, 405)
  } finally {
    await pilot.close()
  }
})

test('a change posted from one window reaches the live socket at once, not at the next look', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const ws = new WebSocket(`${pilot.url.replace('http', 'ws')}ws?live=1`, { headers: { origin: new URL(pilot.url).origin } })
  const got: { type: string; data: any; at: number }[] = []
  ws.on('message', (m) => got.push({ ...JSON.parse(String(m)), at: Date.now() }))
  try {
    await new Promise((r) => ws.once('open', r))
    await new Promise((r) => setTimeout(r, 100))
    assert.deepEqual(got.map((m) => m.type).sort(), ['billing', 'jobs', 'queue'])
    const sent = Date.now()
    const r = await fetch(`${pilot.url}api/billing`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(pilot.url).origin }, body: JSON.stringify({ balanceUsd: 12.5 }) })
    assert.equal(r.status, 200)
    await new Promise((r) => setTimeout(r, 150))
    const pushed = got.filter((m) => m.type === 'billing').slice(1)
    assert.equal(pushed.length, 1, 'only the billing changed, sent once')
    assert.ok(pushed[0].at - sent < 500, 'before the 1 s look')
    assert.equal(got.filter((m) => m.type === 'jobs').length, 1, 'unchanged messages are not sent again')
  } finally {
    ws.close()
    await pilot.close()
  }
})

test('the live socket is refused from another origin or host', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const port = new URL(pilot.url).port
  const opens = (headers: Record<string, string>) =>
    new Promise<boolean>((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?live=1`, { headers })
      ws.on('open', () => (ws.close(), done(true)))
      ws.on('error', () => done(false))
    })
  try {
    assert.equal(await opens({ origin: 'https://evil.example' }), false)
    assert.equal(await opens({ host: `evil.example:${port}` }), false)
    assert.equal(await opens({ origin: `http://127.0.0.1:${port}` }), true)
  } finally {
    await pilot.close()
  }
})
