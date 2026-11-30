// SPDX-License-Identifier: AGPL-3.0-only
// The queue as `eitri serve` runs it, with the mock agent: run order as
// arranged, one job at a time, cancel and re-queue, the inbox folder, a note on
// a queued job, and a note on a finished job running a correction pass on it.
// Needs Chrome and the upstream build; skipped without them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binaryStl, syntheticFixtures } from '../src/fixtures.ts'
import { jobState, readJournal, type JournalEvent } from '../src/journal.ts'
import { startPilotServer, type PilotServer } from '../src/pilot-server.ts'
import { Queue } from '../src/queue.ts'
import { checkUpstreamBuilt, findChrome } from '../src/upstream-adapter/index.ts'
import { loadConfig } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'

// config.local.json may run jobs side by side; these tests count on one at a time unless they say otherwise.
const oneAtATime = () => {
  const c = loadConfig(NO_LOCAL)
  return { ...c, queue: { ...c.queue, maxParallel: 1 } }
}

const ready = (() => {
  try {
    checkUpstreamBuilt()
    findChrome()
    return true
  } catch {
    return false
  }
})()
const skip = !ready && 'needs Chrome and the upstream build'
const plate = binaryStl(syntheticFixtures().find((f) => f.name === 'plate-hole')!.tris)

function setup(hole = '10') {
  const root = mkdtempSync(join(tmpdir(), 'eitri-queue-'))
  mkdirSync(join(root, 'scans'))
  const scan = (name: string) => {
    const path = join(root, 'scans', `${name}.stl`)
    writeFileSync(path, plate)
    return path
  }
  // The scan's hole is Ø10; the mock models it at `hole` and applies a note naming a diameter.
  const queue = new Queue({ agent: 'mock', auth: 'subscription', maxTurns: 100, timeoutMin: 5, root, pollMs: 200, agentEnv: { EITRI_MOCK_HOLE: hole }, config: oneAtATime() })
  return { root, scan, queue }
}
const events = (root: string, jobId: string) => readJournal(join(root, 'jobs', jobId, 'journal.jsonl'))
const status = (root: string, jobId: string) => jobState(events(root, jobId)).status
async function until(what: string, ok: () => boolean, ms = 120_000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`timed out: ${what}`)
}
const ts = (root: string, jobId: string, type: string) => Date.parse(events(root, jobId).find((e) => e.type === type)!.ts)
const post = async (pilot: PilotServer, path: string, body: unknown) => {
  const r = await fetch(`${pilot.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, text: await r.text() }
}
const note = { text: 'Le trou fait Ø10, pas Ø8.', priority: 'correction', anchor: { kind: 'region', point: [35, 20, 4], radius: 3 } }

test('jobs run one at a time in the order arranged; cancel, re-queue, outbox', { skip, timeout: 400_000 }, async () => {
  const { root, scan, queue } = setup()
  const pilot = await startPilotServer({ root, port: 0, queue })
  try {
    const a = queue.add(scan('a'))
    const b = queue.add(scan('b'))
    const c = queue.add(scan('c'))
    assert.deepEqual(queue.order(), [a, b, c])
    assert.equal((await post(pilot, 'api/queue', { action: 'move', jobId: c, to: 0 })).status, 202)
    assert.equal((await post(pilot, 'api/queue', { action: 'cancel', jobId: b })).status, 202)
    assert.deepEqual(queue.order(), [c, a])
    const listed = (await (await fetch(`${pilot.url}api/jobs`)).json()) as { jobId: string; position: number | null; status: string }[]
    assert.equal(listed.find((j) => j.jobId === c)?.position, 0)
    queue.start()
    await until('both done', () => status(root, a) === 'done' && status(root, c) === 'done')
    assert.ok(ts(root, c, 'job.finished') <= ts(root, a, 'job.started'), 'c ran first, and a only after c ended')
    assert.equal(status(root, b), 'failed')
    assert.match(jobState(events(root, b)).endReason ?? '', /cancelled/)
    for (const id of [a, c]) assert.ok(readdirSync(join(root, 'outbox', id)).some((f) => f.endsWith('.step')), `${id} has its STEP in the outbox`)
    // The cancelled job, re-queued from the window, runs from its scan.
    assert.equal((await post(pilot, 'api/queue', { action: 'requeue', jobId: b })).status, 202)
    await until('b done', () => status(root, b) === 'done')
    assert.equal(jobState(events(root, b)).mode, 'fresh')
  } finally {
    await queue.stop()
    await pilot.close()
  }
})

test('a scan dropped in the inbox folder becomes a job and leaves the folder', { skip, timeout: 300_000 }, async () => {
  const { root, queue } = setup()
  queue.start()
  try {
    writeFileSync(join(root, 'inbox', 'dropped part.stl'), plate)
    await until('a job', () => existsSync(join(root, 'jobs')) && readdirSync(join(root, 'jobs')).some((d) => d.includes('dropped')))
    const jobId = readdirSync(join(root, 'jobs')).find((d) => d.includes('dropped'))!
    assert.ok(!existsSync(join(root, 'inbox', 'dropped part.stl')), 'taken out of the inbox')
    assert.equal(readdirSync(join(root, 'inbox', 'taken')).length, 1)
    assert.equal((events(root, jobId)[0] as JournalEvent<'job.created'>).data.source, 'dropped part.stl')
    await until('done', () => status(root, jobId) === 'done')
  } finally {
    await queue.stop()
  }
})

test('notes: one left on a queued job reaches the agent at its start; one on a finished job runs a correction pass on its result', { skip, timeout: 600_000 }, async () => {
  const { root, scan, queue } = setup('8')
  const pilot = await startPilotServer({ root, port: 0, queue })
  try {
    // Before the start.
    const early = queue.add(scan('early'))
    assert.equal((await post(pilot, `api/jobs/${early}/notes`, note)).status, 202)
    queue.start()
    await until('early done', () => status(root, early) === 'done')
    let ev = events(root, early)
    const read = ev.findIndex((e) => e.type === 'note.read')
    const firstAdd = ev.findIndex((e) => e.type === 'tool.called' && e.data.tool === 'reverse_feature_add')
    assert.ok(read >= 0 && read < firstAdd, 'the note came with the first call, before any feature')
    assert.equal(ev.find((e): e is JournalEvent<'note.resolved'> => e.type === 'note.resolved')?.data.outcome, 'applied')

    // After the end: a second job, the hole left at Ø8 — short of the criteria, so to review — then a note on its result.
    const late = queue.add(scan('late'))
    await until('late ended', () => status(root, late) === 'needs_review', 300_000)
    assert.match(jobState(events(root, late)).endReason ?? '', /criteria not met/)
    const firstStep = jobState(events(root, late)).lastResult!.step
    assert.equal((await post(pilot, `api/jobs/${late}/notes`, note)).status, 202)
    assert.equal(jobState(events(root, late)).mode, 'correction', 're-queued for a correction pass')
    await until('correction done', () => {
      const s = jobState(events(root, late))
      return s.status === 'done' && s.attempts === 2
    })
    ev = events(root, late)
    const started = ev.filter((e): e is JournalEvent<'job.started'> => e.type === 'job.started')
    assert.deepEqual(started.map((e) => e.data.mode), ['fresh', 'correction'])
    const second = ev.slice(ev.indexOf(started[1]))
    const calls = second.filter((e): e is JournalEvent<'tool.called'> => e.type === 'tool.called').map((e) => e.data.tool)
    assert.ok(!calls.includes('reverse_feature_add'), 'nothing rebuilt: the feature history came back with the result')
    assert.ok(calls.includes('reverse_feature_update'))
    assert.equal(second.find((e): e is JournalEvent<'note.resolved'> => e.type === 'note.resolved')?.data.outcome, 'applied')
    const snaps = ev.filter((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created')
    assert.ok(snaps.at(-1)!.data.metrics!.withinPct! > 99, 'the corrected hole fits the scan')
    assert.ok(existsSync(firstStep), 'the outbox holds the corrected STEP')
  } finally {
    await queue.stop()
    await pilot.close()
  }
})

test('two jobs run side by side with maxParallel 2; one on hold waits until released', { skip, timeout: 400_000 }, async () => {
  const { root, scan, queue } = setup()
  ;(queue as unknown as { o: { config: { queue: { maxParallel: number } } } }).o.config.queue.maxParallel = 2
  const [a, b, c] = ['a', 'b', 'c'].map((n) => queue.add(scan(n), `${n}.stl`))
  queue.hold(c)
  queue.start()
  try {
    await until('a and b done', () => status(root, a) === 'done' && status(root, b) === 'done')
    assert.ok(ts(root, b, 'job.started') < ts(root, a, 'job.finished'), 'b started before a ended')
    assert.equal(status(root, c), 'queued', 'c held')
    queue.release(c)
    await until('c done', () => status(root, c) === 'done')
  } finally {
    await queue.stop()
  }
})
