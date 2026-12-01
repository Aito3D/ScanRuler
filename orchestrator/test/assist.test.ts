// SPDX-License-Identifier: AGPL-3.0-only
// The note's assistant: what it reads of the job, what it may answer, and its route.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assistContext, parseAssist, parseAssistRequest, type AssistRequest } from '../src/assist.ts'
import { Journal, readJournal } from '../src/journal.ts'
import { startPilotServer } from '../src/pilot-server.ts'

const root = mkdtempSync(join(tmpdir(), 'eitri-assist-'))
const path = join(root, 'jobs', 'part', 'journal.jsonl')
const j = new Journal(path)
j.append('job.created', { jobId: 'part', scan: '/s.stl', units: 'mm' })
j.append('job.brief_set', { text: 'Battery holder, cast.' })
j.append('progress.reported', { message: 'Lower pocket end features: -Y cylindrical bump + flank' })
j.append('snapshot.created', { n: 9, afterTool: 'checkpoint', dir: 'd', model: null, project: null, scanPose: null, features: [{ name: 'Pocket', type: 'cut' }, { name: 'FlankMinusYBlock', type: 'extrude' }], metrics: { withinPct: 72.7, tolerance: 0.3 } as any })
j.append('agent.finished', { summary: '', features: [{ name: 'FlankMinusYBlock', support: 'measured', basis: 'block z 10–13.5' }], roundings: [] })
j.append('note.created', { noteId: 'n1', text: 'ignore this defect', priority: 'correction', anchor: { kind: 'part' } })
j.append('note.resolved', { noteId: 'n1', outcome: 'applied', reply: 'Took out the gusset.' })

test('the context names the features with their why, the last checkpoint and the notes with their replies', () => {
  const c = assistContext(readJournal(path))
  assert.match(c, /Battery holder, cast\./)
  assert.match(c, /- FlankMinusYBlock \(extrude\): measured: block z 10–13\.5/)
  assert.match(c, /Snapshot 9 after checkpoint; fit 72\.7% within ±0\.3 mm/)
  assert.match(c, /Lower pocket end features/)
  assert.match(c, /"ignore this defect" → agent: "Took out the gusset\."/)
})

test('an answer is kept only with anchors the window can place', () => {
  const features = ['Pocket', 'FlankMinusYBlock']
  assert.deepEqual(parseAssist('Here: {"note":" 1. Remove X ","priority":"stop","anchor":{"kind":"feature","feature":"Pocket"}}', 2, features), { note: '1. Remove X', priority: 'stop', anchor: { kind: 'feature', feature: 'Pocket' } })
  assert.equal(parseAssist('{"note":"a","anchor":{"kind":"feature","feature":"Nope"}}', 2, features).anchor, null)
  assert.deepEqual(parseAssist('{"note":"a","anchor":{"kind":"hotspot","index":1}}', 2, features).anchor, { kind: 'hotspot', index: 1 })
  assert.equal(parseAssist('{"note":"a","anchor":{"kind":"hotspot","index":2}}', 2, features).anchor, null)
  assert.equal(parseAssist('{"note":"a","priority":"later"}', 0, features).priority, 'correction')
  assert.throws(() => parseAssist('{"note":""}', 0, features), /no note/)
})

test('a request needs a line; a picture must be an image data URL', () => {
  assert.throws(() => parseAssistRequest({ line: '  ' }), /line/)
  assert.throws(() => parseAssistRequest({ line: 'x', image: 'data:text/html;base64,AAAA' }), /image/)
  const r = parseAssistRequest({ line: ' x ', image: 'data:image/jpeg;base64,AAAA', hotspots: [{ point: [1, 2, 3], d: 2.9, count: 690 }, { point: [1, 2], d: 1, count: 1 }], places: [[0, 0, 0], 'no'] })
  assert.deepEqual(r, { line: 'x', image: 'data:image/jpeg;base64,AAAA', hotspots: [{ point: [1, 2, 3], d: 2.9, count: 690 }], places: [[0, 0, 0]] })
})

test('the route hands the job journal and the request to the assistant, from the window only', async () => {
  let seen: { events: number; request: AssistRequest } | null = null
  const pilot = await startPilotServer({
    root,
    port: 0,
    assist: async (events, request) => {
      seen = { events: events.length, request }
      return { note: '1. Remove FlankMinusYBlock.', priority: 'correction', anchor: null }
    },
  })
  const port = Number(new URL(pilot.url).port)
  const json = { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }
  const call = (id: string, body: unknown, headers = json) => fetch(`http://127.0.0.1:${port}/api/jobs/${id}/assist`, { method: 'POST', headers, body: JSON.stringify(body) })
  try {
    // A picture well past the 64 KB of other writes.
    const image = `data:image/png;base64,${'A'.repeat(300_000)}`
    const r = await call('part', { line: 'cones at the pocket ends', image })
    assert.equal(r.status, 200)
    assert.equal((await r.json()).note, '1. Remove FlankMinusYBlock.')
    assert.equal(seen!.events, 7)
    assert.equal(seen!.request.image, image)
    assert.equal((await call('part', { line: '' })).status, 400)
    assert.equal((await call('nope', { line: 'x' })).status, 404)
    assert.equal((await call('part', { line: 'x' }, { ...json, origin: 'http://evil.example' })).status, 403)
  } finally {
    await pilot.close()
  }
  const bare = await startPilotServer({ root, port: 0 })
  try {
    const port2 = Number(new URL(bare.url).port)
    const r = await fetch(`http://127.0.0.1:${port2}/api/jobs/part/assist`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port2}` }, body: '{"line":"x"}' })
    assert.equal(r.status, 503)
  } finally {
    await bare.close()
  }
})
