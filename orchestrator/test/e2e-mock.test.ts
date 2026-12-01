// SPDX-License-Identifier: AGPL-3.0-only
// The whole path with the mock agent: headless tab, proxy, journal, snapshots,
// STEP; and a job killed mid-run recovered from its journal.
// Needs Chrome and the upstream build; skipped without them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeSyntheticFixtures } from '../src/fixtures.ts'
import { jobState, readJournal } from '../src/journal.ts'
import { recoverJob, runJob, type RunOptions } from '../src/run.ts'
import { startPilotServer } from '../src/pilot-server.ts'
import WebSocket from 'ws'
import { REPO, checkUpstreamBuilt, findChrome } from '../src/upstream-adapter/index.ts'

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
/** Eitri's own top-level folders: anything changed outside them is an upstream file. */
const EITRI_FOLDERS = ['orchestrator', 'shared', 'pilot', 'fixtures', 'inbox', 'outbox', 'jobs', 'docs-pilot']
const fixture = (root: string) => writeSyntheticFixtures(join(root, 'fixtures'))[0]
const opts = (root: string): RunOptions => ({ agent: 'mock', auth: 'subscription', maxTurns: 20, timeoutMin: 5, root })
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('a scan becomes a STEP through the proxy, every call journaled, snapshots taken', { skip, timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-e2e-'))
  const r = await runJob(fixture(root), opts(root))
  assert.equal(r.status, 'done', r.error)
  assert.match(readFileSync(r.step!, 'utf8').slice(0, 200), /ISO-10303-21/)
  assert.ok(existsSync(r.project!))

  const events = readJournal(join(r.jobDir, 'journal.jsonl'))
  const called = events.filter((e) => e.type === 'tool.called').map((e) => e.data.id)
  const answered = events.filter((e) => e.type === 'tool.result').map((e) => e.data.id)
  assert.deepEqual(answered, called, 'every call has its result, in order')
  assert.ok(called.length >= 8, `${called.length} calls`)
  const snaps = events.filter((e) => e.type === 'snapshot.created')
  assert.ok(snaps.length >= 3, `${snaps.length} snapshots`)
  const last = snaps.at(-1)!.data
  assert.ok(last.model && existsSync(last.model), 'the last snapshot has the model mesh')
  assert.ok(last.project && existsSync(last.project), 'a checkpoint saves the project')
  assert.equal(last.metrics?.bodies, 1)
  for (const s of snaps.filter((e) => e.data.model)) assert.ok(s.data.step && existsSync(s.data.step) && typeof s.data.stepMs === 'number', `snapshot ${s.data.n} has its STEP and how long it took`)
  assert.ok(last.metrics!.withinPct! > 90 && last.metrics!.withinPct! <= 100, `within ${last.metrics?.withinPct} %`)
  assert.equal(jobState(events).status, 'done')
  assert.ok(events.some((e) => e.type === 'question.opened'))
  assert.ok(events.some((e) => e.type === 'agent.finished'))

  const changed = execFileSync('git', ['status', '--porcelain', '--', ...EITRI_FOLDERS.map((f) => `:!${f}`), ':!graphify-out'], { cwd: REPO, encoding: 'utf8' })
  assert.equal(changed.trim(), '', 'no upstream file changed')
})

test('a killed job recovers from its journal and carries on from its checkpoint', { skip, timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-e2e-'))
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const child = spawn(process.execPath, [cli, 'run', fixture(root), '--agent', 'mock', '--root', root], {
    env: { ...process.env, EITRI_MOCK_STALL: '1' },
    stdio: 'ignore',
    detached: true,
  })
  // Wait for the checkpoint after the sketch, then kill the orchestrator outright.
  let jobId = ''
  for (let i = 0; i < 600 && !jobId; i++) {
    await new Promise((r) => setTimeout(r, 200))
    const [id] = existsSync(join(root, 'jobs')) ? readdirSync(join(root, 'jobs')).filter((d) => !d.startsWith('.')) : []
    if (id && jobState(readJournal(join(root, 'jobs', id, 'journal.jsonl'))).lastProject) jobId = id
  }
  assert.ok(jobId, 'the job reached its first checkpoint')
  const exited = new Promise((r) => child.once('exit', r))
  process.kill(-child.pid!, 'SIGKILL')
  // Reaped first: until then the dead process is a zombie, still seen as the job's owner.
  await exited
  const journalPath = join(root, 'jobs', jobId, 'journal.jsonl')
  assert.equal(jobState(readJournal(journalPath)).status, 'running', 'killed: no end in the journal')
  const { pids } = JSON.parse(readFileSync(join(root, 'jobs', jobId, 'runtime.json'), 'utf8')) as { pids: number[] }

  const r = await recoverJob(jobId, opts(root))
  assert.equal(r.status, 'done', r.error)
  assert.ok(existsSync(r.step!))
  assert.ok(pids.every((p) => !alive(p)), 'the dead run’s Chrome and server were cleaned up')
  const events = readJournal(journalPath)
  const recovered = events.find((e) => e.type === 'job.recovered')
  assert.ok(recovered?.data.project, 'recovered from the saved project')
  // The sketch came back with the project: after the recovery only the extrude is added.
  const after = events.slice(events.indexOf(recovered!))
  const adds = after.filter((e) => e.type === 'tool.called' && e.data.tool === 'reverse_feature_add')
  assert.equal(adds.length, 1)
  const ids = events.filter((e) => e.type === 'tool.called').map((e) => e.data.id)
  assert.equal(new Set(ids).size, ids.length, 'call ids keep counting across the recovery')
  const switched = events.findLast((e) => e.type === 'agent.switched')
  assert.equal(switched?.type === 'agent.switched' && switched.data.auth, 'subscription', 'the recovered run bills what it runs on')
  assert.ok(switched!.seq < recovered!.seq && switched!.seq > events.find((e) => e.type === 'job.started')!.seq)
})

test('the pilot window follows a running job, scrubs and maps deviation, and the job is unaffected', { skip, timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-e2e-'))
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    const job = runJob(fixture(root), { ...opts(root), agentEnv: { EITRI_MOCK_DELAY_MS: '600' } })
    // Wait for a snapshot with a model while the job still runs.
    let jobId = ''
    let snap = 0
    for (let i = 0; i < 600 && !snap; i++) {
      await new Promise((r) => setTimeout(r, 100))
      const [id] = existsSync(join(root, 'jobs')) ? readdirSync(join(root, 'jobs')).filter((d) => !d.startsWith('.')) : []
      if (!id) continue
      jobId = id
      const s = readJournal(join(root, 'jobs', id, 'journal.jsonl')).find((e) => e.type === 'snapshot.created' && e.data.model)
      if (s?.type === 'snapshot.created') snap = s.data.n
    }
    assert.ok(snap, 'a snapshot with a model appeared')
    const received: number[] = []
    const ws = new WebSocket(`${pilot.url.replace('http', 'ws')}ws?job=${jobId}`)
    ws.on('message', (m) => received.push(...(JSON.parse(String(m)).events as { seq: number }[]).map((e) => e.seq)))
    const jobs = (await (await fetch(`${pilot.url}api/jobs`)).json()) as { jobId: string; status: string }[]
    assert.equal(jobs[0].status, 'running', 'still running while the window reads')
    const scan = Buffer.from(await (await fetch(`${pilot.url}api/jobs/${jobId}/scan.bin`)).arrayBuffer())
    const vertices = scan.readUInt32LE(0)
    const dev = await fetch(`${pilot.url}api/jobs/${jobId}/snapshots/${snap}/deviation.bin`)
    assert.equal(dev.status, 200)
    const d = new Float32Array(await dev.arrayBuffer())
    assert.equal(d.length, vertices, 'one reading per scan vertex')
    assert.ok(d.filter((x) => Math.abs(x) < 0.1).length / d.length > 0.9, 'the block fits its scan')
    assert.equal((await fetch(`${pilot.url}api/jobs/${jobId}/snapshots/1/model.stl`)).status, 404, 'a sketch-only snapshot has no model')
    assert.equal((await fetch(`${pilot.url}api/jobs/..%2F..%2Fetc/scan.bin`)).status, 404, 'no path escapes the jobs folder')

    const r = await job
    assert.equal(r.status, 'done', r.error)
    // The socket trails the journal by a tick or two: wait until it has as
    // many events as the finished journal, or the deadline, then compare.
    const seqs = readJournal(join(r.jobDir, 'journal.jsonl')).map((e) => e.seq)
    for (const until = Date.now() + 10_000; received.length < seqs.length && Date.now() < until; ) await new Promise((done) => setTimeout(done, 50))
    // A moment more: a late duplicate would only show after the count was reached.
    await new Promise((done) => setTimeout(done, 200))
    ws.close()
    assert.deepEqual(received, seqs, 'the window saw every event, in order, once')
  } finally {
    await pilot.close()
  }
})
