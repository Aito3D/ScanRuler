// SPDX-License-Identifier: AGPL-3.0-only
// The pilot server's writes: only from its own window, only well-formed, only to a live job.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../src/journal.ts'
import { startPilotServer } from '../src/pilot-server.ts'

const root = mkdtempSync(join(tmpdir(), 'eitri-pilot-'))
const live = new Journal(join(root, 'jobs', 'live', 'journal.jsonl'))
live.append('job.created', { jobId: 'live', scan: '/s.stl', units: 'mm' })
live.append('job.started', { mode: 'fresh', attempt: 1 })
new Journal(join(root, 'jobs', 'waiting', 'journal.jsonl')).append('job.created', { jobId: 'waiting', scan: '/s.stl', units: 'mm' })
const ended = new Journal(join(root, 'jobs', 'ended', 'journal.jsonl'))
ended.append('job.created', { jobId: 'ended', scan: '/s.stl', units: 'mm' })
ended.append('job.failed', { error: 'x', durationMs: 1 })

const post = (port: number, path: string, body: string, headers: Record<string, string>) =>
  new Promise<number>((done, fail) => {
    const r = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      res.resume()
      done(res.statusCode ?? 0)
    })
    r.on('error', fail)
    r.end(body)
  })

test('writes are accepted only from the window, well-formed, for a live job', async () => {
  const pilot = await startPilotServer({ root, port: 0, profiles: [{ name: 'usine', label: 'Usinée', tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }] })
  const port = Number(new URL(pilot.url).port)
  const json = { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }
  const note = JSON.stringify({ text: 'Le trou fait Ø10', priority: 'correction', anchor: { kind: 'region', point: [35, 20, 4], radius: 3 } })
  try {
    assert.equal(await post(port, '/api/jobs/live/notes', note, json), 202)
    const line = JSON.parse(readFileSync(join(root, 'jobs', 'live', 'inbox.jsonl'), 'utf8').trim())
    assert.equal(line.type, 'note')
    assert.equal(await post(port, '/api/jobs/live/control', '{"type":"pause"}', json), 202)
    assert.equal(await post(port, '/api/jobs/live/control', note, json), 400, 'a note is not a control')
    assert.equal(await post(port, '/api/jobs/live/notes', note, { 'content-type': 'text/plain', origin: json.origin }), 403, 'not JSON: a cross-site form')
    assert.equal(await post(port, '/api/jobs/live/notes', note, { ...json, origin: 'https://evil.example' }), 403, 'another origin')
    assert.equal(await post(port, '/api/jobs/live/notes', note, { ...json, host: `evil.example:${port}` }), 421, 'another host name')
    assert.equal(await post(port, '/api/jobs/live/notes', '{"text":"x","priority":"urgent"}', json), 400)
    assert.equal(await post(port, '/api/jobs/live/notes', 'x'.repeat(70_000), json), 400, 'too large')
    assert.equal(await post(port, '/api/jobs/ended/notes', note, json), 409, 'a note on a result needs the queue')
    assert.equal(await post(port, '/api/jobs/waiting/notes', note, json), 202, 'a note on a queued job waits for its run')
    assert.equal(await post(port, '/api/jobs/waiting/control', '{"type":"pause"}', json), 409, 'nothing to pause yet')
    assert.equal(await post(port, '/api/queue', '{"action":"cancel","jobId":"waiting"}', json), 503, 'no queue without eitri serve')
    assert.equal(await post(port, '/api/jobs/live/control', '{"type":"profile","profile":"usine"}', json), 202, 'a running job takes a profile through its inbox')
    assert.equal(await post(port, '/api/jobs/live/control', '{"type":"profile","profile":"nope"}', json), 400, 'only a known profile')
    assert.equal(await post(port, '/api/jobs/ended/control', '{"type":"profile","profile":"usine"}', json), 409, 'not once the job has ended')
    assert.equal(await post(port, '/api/jobs/nope/notes', note, json), 404)
    assert.ok(!existsSync(join(root, 'jobs', 'ended', 'inbox.jsonl')))
  } finally {
    await pilot.close()
  }
})
