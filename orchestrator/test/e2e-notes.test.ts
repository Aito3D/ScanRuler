// SPDX-License-Identifier: AGPL-3.0-only
// Notes and controls end to end, through the pilot server as the window sends
// them: a correction note on a hole changes that feature in the running job;
// pause holds the agent at its next call; stop halts it cleanly.
// Needs Chrome and the upstream build; skipped without them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syntheticFixtures, binaryStl } from '../src/fixtures.ts'
import { readJournal, type JournalEvent } from '../src/journal.ts'
import { startPilotServer, type PilotServer } from '../src/pilot-server.ts'
import { runJob, type RunOptions } from '../src/run.ts'
import { checkUpstreamBuilt, findChrome } from '../src/upstream-adapter/index.ts'
import { writeFileSync } from 'node:fs'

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

function setup(fixture: string) {
  const root = mkdtempSync(join(tmpdir(), 'eitri-notes-'))
  const f = syntheticFixtures().find((x) => x.name === fixture)!
  const scan = join(root, `${f.name}.stl`)
  writeFileSync(scan, binaryStl(f.tris))
  return { root, scan }
}
const opts = (root: string, env: Record<string, string>): RunOptions => ({ agent: 'mock', auth: 'subscription', maxTurns: 400, timeoutMin: 5, root, agentEnv: env })

/** The only job's journal, once `until` holds for it. */
async function waitFor(root: string, until: (events: JournalEvent[]) => boolean, what: string): Promise<{ jobId: string; events: JournalEvent[] }> {
  for (let i = 0; i < 1200; i++) {
    await new Promise((r) => setTimeout(r, 100))
    const [jobId] = existsSync(join(root, 'jobs')) ? readdirSync(join(root, 'jobs')).filter((d) => !d.startsWith('.')) : []
    if (!jobId) continue
    const events = readJournal(join(root, 'jobs', jobId, 'journal.jsonl'))
    if (until(events)) return { jobId, events }
  }
  throw new Error(`timed out waiting for ${what}`)
}

const send = async (pilot: PilotServer, jobId: string, what: 'notes' | 'control', body: unknown) => {
  const r = await fetch(`${pilot.url}api/jobs/${jobId}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal(r.status, 202, await r.text())
}
const calls = (events: JournalEvent[]) => events.filter((e): e is JournalEvent<'tool.called'> => e.type === 'tool.called')
const snapshots = (events: JournalEvent[]) => events.filter((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created')

test('a correction note on the hole diameter changes that feature without restarting the job', { skip, timeout: 300_000 }, async () => {
  const { root, scan } = setup('plate-hole')
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    // The mock models the hole Ø8; the scan's hole is Ø10.
    const job = runJob(scan, opts(root, { EITRI_MOCK_HOLE: '8', EITRI_MOCK_AWAIT_NOTES: '1', EITRI_MOCK_DELAY_MS: '150' }))
    const { jobId, events: before } = await waitFor(
      root,
      (ev) => snapshots(ev).some((s) => JSON.stringify(s.data.features).includes('"Hole"') && s.data.metrics?.withinPct !== undefined),
      'the hole to be built',
    )
    const withinBefore = snapshots(before).at(-1)!.data.metrics!.withinPct!
    // Clicked on the hole's wall in the scan, as the window anchors it.
    await send(pilot, jobId, 'notes', { text: 'Le trou fait Ø10, pas Ø8.', priority: 'correction', anchor: { kind: 'region', point: [35, 20, 4], radius: 3 } })
    const r = await job
    assert.equal(r.status, 'done', r.error)

    const events = readJournal(join(r.jobDir, 'journal.jsonl'))
    const types = events.map((e) => e.type)
    assert.equal(types.filter((t) => t === 'job.created').length, 1)
    assert.ok(!types.includes('job.recovered'), 'never restarted')
    const created = events.find((e) => e.type === 'note.created')!
    const read = events.find((e): e is JournalEvent<'note.read'> => e.type === 'note.read')!
    const update = calls(events).find((e) => e.data.tool === 'reverse_feature_update')!
    const resolved = events.find((e): e is JournalEvent<'note.resolved'> => e.type === 'note.resolved')!
    assert.ok(created.seq < read.seq && read.seq < update.seq && update.seq < resolved.seq, 'created → read → feature edited → resolved')
    assert.equal(resolved.data.outcome, 'applied')
    assert.equal((update.data.args as { feature: string }).feature, 'Hole sketch', 'the existing feature was edited')
    assert.match(JSON.stringify(read.data.as), /"madeBy":"Hole"/, 'the note was placed on the hole the cut made')
    const holeAdds = calls(events).filter((e) => e.data.tool === 'reverse_feature_add' && JSON.stringify(e.data.args).includes('"Hole"'))
    assert.equal(holeAdds.length, 1, 'the hole was not built again')
    const withinAfter = snapshots(events).at(-1)!.data.metrics!.withinPct!
    assert.ok(withinAfter > withinBefore + 1, `the model fits the scan better: ${withinBefore.toFixed(1)} % → ${withinAfter.toFixed(1)} %`)
  } finally {
    await pilot.close()
  }
})

test('pause holds the agent at its next call; resume lets it go on', { skip, timeout: 300_000 }, async () => {
  const { root, scan } = setup('block-40x20x12')
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    const job = runJob(scan, opts(root, { EITRI_MOCK_DELAY_MS: '400' }))
    const { jobId } = await waitFor(root, (ev) => snapshots(ev).length >= 1, 'a first snapshot')
    await send(pilot, jobId, 'control', { type: 'pause' })
    const { events: paused } = await waitFor(root, (ev) => ev.some((e) => e.type === 'job.paused'), 'the pause')
    await new Promise((r) => setTimeout(r, 1500))
    const held = readJournal(join(root, 'jobs', jobId, 'journal.jsonl'))
    // At most the call already running when the pause came finishes.
    assert.ok(calls(held).length <= calls(paused).length + 1, `no new calls while paused (${calls(paused).length} → ${calls(held).length})`)
    assert.ok(!held.some((e) => e.type === 'job.finished'))
    await send(pilot, jobId, 'control', { type: 'resume' })
    const r = await job
    assert.equal(r.status, 'done', r.error)
    const events = readJournal(join(r.jobDir, 'journal.jsonl'))
    assert.ok(calls(events).length > calls(held).length, 'the agent went on')
    assert.ok(events.some((e) => e.type === 'job.resumed'))
  } finally {
    await pilot.close()
  }
})

test('stop halts the agent at its next call and keeps what was built for review', { skip, timeout: 300_000 }, async () => {
  const { root, scan } = setup('plate-hole')
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    // Waits for notes forever: only a stop ends it.
    const job = runJob(scan, opts(root, { EITRI_MOCK_HOLE: '10', EITRI_MOCK_AWAIT_NOTES: '1', EITRI_MOCK_DELAY_MS: '100' }))
    const { jobId } = await waitFor(root, (ev) => snapshots(ev).some((s) => JSON.stringify(s.data.features).includes('"Hole"')), 'the hole to be built')
    await send(pilot, jobId, 'control', { type: 'stop' })
    const r = await job
    assert.equal(r.status, 'needs_review')
    assert.ok(r.step && existsSync(r.step), 'what was built is exported')
    const events = readJournal(join(r.jobDir, 'journal.jsonl'))
    const finished = events.find((e): e is JournalEvent<'job.finished'> => e.type === 'job.finished')!
    assert.match(finished.data.reason ?? '', /stopped/)
    const stopAt = events.findIndex((e) => e.type === 'job.stop_requested')
    assert.ok(calls(events.slice(stopAt)).length <= 2, 'at most the call running and the one refused')
  } finally {
    await pilot.close()
  }
})

test('a stop ends an agent that never makes another call, after the grace, instead of waiting on it', { skip, timeout: 300_000 }, async () => {
  const { root, scan } = setup('block-40x20x12')
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    // Hangs after its checkpoint, as an agent deep in a long turn: the proxy never gets a call to answer with the stop.
    const job = runJob(scan, { ...opts(root, { EITRI_MOCK_STALL: '1' }), stopGraceMs: 1000 })
    const { jobId } = await waitFor(root, (ev) => snapshots(ev).some((s) => s.data.project), 'the checkpoint')
    await send(pilot, jobId, 'control', { type: 'stop' })
    const r = await job
    const events = readJournal(join(r.jobDir, 'journal.jsonl'))
    const ended = events.find((e): e is JournalEvent<'agent.ended'> => e.type === 'agent.ended')
    assert.ok(ended && !ended.data.ok, 'the agent was ended, not left to finish')
    // From the stop as journalled to the agent's end: validation and export after it take their own time.
    const stopped = events.find((e) => e.type === 'job.stop_requested')!
    const took = Date.parse(ended.ts) - Date.parse(stopped.ts)
    assert.ok(took < 30_000, `agent ended ${took} ms after the stop`)
    assert.ok(events.some((e) => e.type === 'job.finished' || e.type === 'job.failed'), 'the run reached its end')
  } finally {
    await pilot.close()
  }
})
