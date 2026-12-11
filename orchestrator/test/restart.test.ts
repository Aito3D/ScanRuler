// SPDX-License-Identifier: AGPL-3.0-only
// Starting a job again from its scan, with another profile, agent or brief, from the pilot window.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../src/journal.ts'
import { restartFrom } from '../src/run.ts'
import { startPilotServer, type ProfileInfo, type QueueControl } from '../src/pilot-server.ts'

const root = mkdtempSync(join(tmpdir(), 'eitri-restart-'))
const job = (id: string, end: (j: Journal) => void) => {
  const j = new Journal(join(root, 'jobs', id, 'journal.jsonl'))
  j.append('job.created', { jobId: id, scan: '/s.stl', units: 'mm' })
  end(j)
}
job('failed', (j) => j.append('job.failed', { error: 'x', durationMs: 1 }))
job('done', (j) => j.append('job.finished', { status: 'done', step: 's.step', project: 'p.scanruler', durationMs: 1 }))
job('running', (j) => j.append('job.started', { mode: 'fresh', attempt: 1 }))

/** What the queue was asked, in order. */
const calls: unknown[][] = []
const queue = new Proxy({ held: new Set(), paused: null, order: () => [] } as unknown as QueueControl, {
  get: (o, k) => (k in o ? o[k as keyof QueueControl] : (...a: unknown[]) => void calls.push([k, ...a])),
})
const profile = (name: string): ProfileInfo => ({ name, label: name, tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }) as ProfileInfo
const pilot = await startPilotServer({
  root,
  port: 0,
  queue,
  profiles: [profile('usine'), profile('fonderie')],
  agent: { models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }], defaultModel: null, defaultAuth: 'subscription', apiKey: false, onCreditExhausted: 'pause_queue' },
})
after(() => pilot.close())

const restart = async (body: object) => {
  calls.length = 0
  const r = await fetch(`${pilot.url}api/queue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restart', ...body }) })
  return { status: r.status, error: ((await r.json()) as { error?: string }).error }
}

test('a job starts again with what was changed, the settings handed to the queue in one go', async () => {
  const r = await restart({ jobId: 'failed', profile: 'fonderie', model: 'claude-sonnet-5-5', auth: null, brief: '  A cable clamp; the holes are 6 mm.  ' })
  assert.equal(r.status, 202, r.error)
  assert.deepEqual(calls, [['restart', 'failed', { profile: 'fonderie', agentSet: true, model: 'claude-sonnet-5-5', auth: null, brief: '  A cable clamp; the holes are 6 mm.  ' }]])
})

test('what is left out stays as the job had it; a done job and a running one can start again too', async () => {
  assert.equal((await restart({ jobId: 'done' })).status, 202)
  assert.deepEqual(calls, [['restart', 'done', {}]])
  assert.equal((await restart({ jobId: 'running', profile: 'usine' })).status, 202)
  assert.deepEqual(calls, [['restart', 'running', { profile: 'usine' }]])
})

test('nothing is written when a setting is refused', async () => {
  for (const [body, error] of [
    [{ jobId: 'failed', profile: 'nope' }, /no profile nope/],
    [{ jobId: 'failed', model: 'gpt-9' }, /no model gpt-9/],
    [{ jobId: 'failed', auth: 'api_key' }, /no API key/],
    [{ jobId: 'failed', brief: 'x'.repeat(4001) }, /brief: up to 4000/],
  ] as const) {
    const r = await restart(body)
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.match(r.error ?? '', error)
    assert.deepEqual(calls, [], `nothing asked of the queue for ${JSON.stringify(body)}`)
  }
})

test('a lost tab restarts from the newest project that holds the alignment', () => {
  const p = { project: '/a.scanruler', since: 1 }
  assert.deepEqual(restartFrom({ n: 1, project: '/1' }, p), { kind: 'aligned', project: '/a.scanruler' }, 'snapshot 1 predates the alignment')
  assert.deepEqual(restartFrom({ n: 2, project: '/2' }, p), { kind: 'checkpoint', n: 2, project: '/2' })
  assert.deepEqual(restartFrom(null, p), { kind: 'aligned', project: '/a.scanruler' })
  assert.deepEqual(restartFrom({ n: 1, project: '/1' }, null), { kind: 'checkpoint', n: 1, project: '/1' })
  assert.deepEqual(restartFrom(null, null), { kind: 'scan' })
})
