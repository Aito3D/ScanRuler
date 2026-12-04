// SPDX-License-Identifier: AGPL-3.0-only
// The pilot server's writes: only from its own window, only well-formed, only to a live job.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import WebSocket from 'ws'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../src/journal.ts'
import { startPilotServer } from '../src/pilot-server.ts'
import { binaryStl, block } from '../src/fixtures.ts'

const root = mkdtempSync(join(tmpdir(), 'eitri-pilot-'))
const live = new Journal(join(root, 'jobs', 'live', 'journal.jsonl'))
live.append('job.created', { jobId: 'live', scan: '/s.stl', units: 'mm' })
live.append('job.started', { mode: 'fresh', attempt: 1 })
new Journal(join(root, 'jobs', 'waiting', 'journal.jsonl')).append('job.created', { jobId: 'waiting', scan: '/s.stl', units: 'mm' })
const ended = new Journal(join(root, 'jobs', 'ended', 'journal.jsonl'))
ended.append('job.created', { jobId: 'ended', scan: '/s.stl', units: 'mm' })
ended.append('job.failed', { error: 'x', durationMs: 1 })
const review = new Journal(join(root, 'jobs', 'review', 'journal.jsonl'))
review.append('job.created', { jobId: 'review', scan: '/s.stl', units: 'mm' })
review.append('job.finished', { status: 'needs_review', step: 's.step', project: 'p.json', durationMs: 1 })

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

test('a scan sent from the window becomes a queued job; nothing else is taken', async () => {
  const taken = join(root, 'taken')
  const added: { path: string; source?: string; profile?: string; first?: boolean; agent?: [string | null, string | null]; brief?: string; approved?: string } = { path: '' }
  const queue = {
    order: () => [],
    move: (_: string, to: number) => (added.first = to === 0),
    cancel() {},
    requeue() {},
    restart() {},
    approve: (jobId: string) => (added.approved = jobId),
    async choose() {},
    remove() {},
    setProfile: (_: string, p: string) => (added.profile = p),
    setAgent: (_: string, model: string | null, auth: string | null) => (added.agent = [model, auth]),
    setBrief: (_: string, text: string) => (added.brief = text),
    resume() {},
    hold() {},
    release() {},
    held: new Set<string>(),
    paused: null,
    add: (path: string, source?: string) => {
      Object.assign(added, { path, source })
      return 'new-job'
    },
    takenPath: (name: string) => {
      mkdirSync(taken, { recursive: true })
      return join(taken, name)
    },
  }
  const agent = { models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }], defaultModel: null, defaultAuth: 'subscription' as const, apiKey: false, onCreditExhausted: 'pause_queue' as const }
  const pilot = await startPilotServer({ root, port: 0, queue, agent, profiles: [{ name: 'usine', label: 'Usinée', tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }] })
  const port = Number(new URL(pilot.url).port)
  const bin = { 'content-type': 'application/octet-stream', origin: `http://127.0.0.1:${port}` }
  try {
    assert.equal(await post(port, '/api/scans?name=../../part%201.stl&profile=usine&first=1', 'solid x', bin), 201)
    assert.equal(added.path, join(taken, 'part 1.stl'), 'the name is stripped of any folder')
    assert.equal(readFileSync(added.path, 'utf8'), 'solid x')
    assert.deepEqual([added.source, added.profile, added.first], ['part 1.stl', 'usine', true])
    assert.equal(await post(port, '/api/scans?name=b.stl&model=claude-sonnet-5-5&auth=subscription', 'x', bin), 201)
    assert.deepEqual(added.agent, ['claude-sonnet-5-5', 'subscription'], 'the model and billing chosen go with the job')
    const brief = 'Bouton de réglage : la fente de clé est cassée, la reconstruire. '.repeat(60).slice(0, 4000)
    assert.equal(await post(port, `/api/scans?name=d.stl&brief=${encodeURIComponent(brief)}`, 'x', bin), 201, 'a long brief fits in the query')
    assert.equal(added.brief, brief.trim(), 'the brief goes with the job, set before the queue can start it')
    assert.equal(await post(port, `/api/scans?name=e.stl&brief=${'x'.repeat(4001)}`, 'x', bin), 400, 'not too long')
    assert.equal(await post(port, '/api/scans?name=c.stl&model=gpt-9', 'x', bin), 400, 'only a model the config offers')
    assert.equal(await post(port, '/api/scans?name=c.stl&auth=api_key', 'x', bin), 400, 'no credits without a key')
    const json = { 'content-type': 'application/json', origin: bin.origin }
    added.agent = undefined
    assert.equal(await post(port, '/api/jobs/waiting/control', '{"type":"agent","model":"claude-sonnet-5-5","auth":null}', json), 202, 'a queued job takes a model')
    assert.deepEqual(added.agent, ['claude-sonnet-5-5', null])
    assert.equal(await post(port, '/api/jobs/live/control', '{"type":"agent","model":null,"auth":null,"rid":"rAgent01"}', json), 202, 'a running agent switches at its next safe point')
    assert.match(readFileSync(join(root, 'jobs', 'live', 'inbox.jsonl'), 'utf8'), /"type":"agent"/)
    assert.equal(await post(port, '/api/jobs/waiting/control', JSON.stringify({ type: 'brief', text: '  Knob, the key slot is broken: rebuild it  ' }), json), 202, 'a queued job takes a brief')
    assert.equal(added.brief, 'Knob, the key slot is broken: rebuild it')
    assert.equal(await post(port, '/api/jobs/live/control', '{"type":"brief","text":"x"}', json), 409, 'a running job takes notes, not a brief')
    assert.equal(await post(port, '/api/jobs/waiting/control', JSON.stringify({ type: 'brief', text: 'x'.repeat(4001) }), json), 400, 'not too long')
    assert.equal(await post(port, '/api/jobs/ended/control', '{"type":"approve"}', json), 409, 'a failed job is not approved')
    assert.equal(await post(port, '/api/jobs/review/control', '{"type":"approve"}', json), 202, 'a result that needs review is')
    assert.equal(added.approved, 'review')
    assert.equal(await post(port, '/api/scans?name=evil.sh', 'x', bin), 400, 'only scan files')
    assert.equal(await post(port, '/api/scans?name=a.stl&profile=nope', 'x', bin), 400, 'only a known profile')
    assert.equal(await post(port, '/api/scans?name=a.stl', '', bin), 400, 'not empty')
    assert.equal(await post(port, '/api/scans?name=a.stl', 'x', { ...bin, 'content-type': 'text/plain' }), 403, 'a cross-site form cannot send one')
    assert.equal(await post(port, '/api/scans?name=a.stl', 'x', { ...bin, origin: 'https://evil.example' }), 403)
    assert.deepEqual(readdirSync(taken).sort(), ['b.stl', 'd.stl', 'part 1.stl'], 'refused uploads leave no file')
  } finally {
    await pilot.close()
  }
})

test('without the queue a scan cannot be sent', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const port = Number(new URL(pilot.url).port)
  try {
    assert.equal(await post(port, '/api/scans?name=a.stl', 'x', { 'content-type': 'application/octet-stream', origin: `http://127.0.0.1:${port}` }), 503)
  } finally {
    await pilot.close()
  }
})

test('billing: the Console balance and who pays for new jobs, set from the window', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const port = Number(new URL(pilot.url).port)
  const json = { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }
  try {
    assert.equal(await post(port, '/api/billing', '{"balanceUsd":200}', json), 200)
    assert.equal(await post(port, '/api/billing', '{"defaultAuth":"api_key"}', json), 400, 'no credits without a key')
    assert.equal(await post(port, '/api/billing', '{"balanceUsd":-5}', json), 400)
    assert.equal(await post(port, '/api/billing', '{"defaultAuth":"subscription"}', { ...json, origin: 'https://evil.example' }), 403)
    const b = await (await fetch(`${pilot.url}api/billing`)).json()
    assert.equal(b.credits.balanceUsd, 200)
    assert.equal(b.credits.leftUsd, 200)
    assert.equal(b.apiKey, false)
  } finally {
    await pilot.close()
  }
})

test('a report is asked for by a real job id only', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  try {
    for (const id of ['nope', '..', 'a%2F..%2F..', 'live']) assert.equal((await fetch(`${pilot.url}api/jobs/${id}/report.md`)).status, 404, id)
  } finally {
    await pilot.close()
  }
})

test('the job list follows a journal as it grows, though summaries are kept between asks', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const grow = new Journal(join(root, 'jobs', 'grow', 'journal.jsonl'))
  grow.append('job.created', { jobId: 'grow', scan: '/s.stl', units: 'mm' })
  const status = async () => ((await (await fetch(`${pilot.url}api/jobs`)).json()) as { jobId: string; status: string }[]).find((j) => j.jobId === 'grow')?.status
  try {
    const before = await status()
    assert.equal(await status(), before)
    grow.append('job.started', { mode: 'fresh', attempt: 1 })
    assert.equal(await status(), 'running')
    assert.notEqual(before, 'running')
  } finally {
    await pilot.close()
  }
})

test('a file the browser has is not sent again', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  mkdirSync(join(root, 'jobs', 'live', 'snapshots', '1'), { recursive: true })
  writeFileSync(join(root, 'jobs', 'live', 'snapshots', '1', 'model.stl'), 'solid x')
  const url = `${pilot.url}api/jobs/live/snapshots/1/model.stl`
  try {
    const first = await fetch(url)
    assert.equal(await first.text(), 'solid x')
    const tag = first.headers.get('etag')
    assert.ok(tag)
    assert.equal((await fetch(url, { headers: { 'if-none-match': tag } })).status, 304)
    const again = await fetch(url, { headers: { 'if-none-match': '"other"' } })
    assert.equal(again.status, 200)
    await again.text()
  } finally {
    await pilot.close()
  }
})

/** The messages a socket gets until `enough` says they are all there (and
 *  200 ms more, so a late duplicate shows), or the deadline passes; `onOpen`
 *  runs once the first message has arrived. */
const listen = (url: string, enough: (got: any[]) => boolean, onOpen?: () => void, ms = 10_000) =>
  new Promise<any[]>((done, fail) => {
    const got: any[] = []
    const ws = new WebSocket(url, { headers: { origin: new URL(url.replace('ws', 'http')).origin } })
    let settling = false
    const finish = () => {
      clearTimeout(deadline)
      ws.close()
      done(got)
    }
    const deadline = setTimeout(finish, ms)
    ws.on('message', (m) => {
      got.push(JSON.parse(String(m)))
      if (got.length === 1) onOpen?.()
      if (!settling && enough(got)) {
        settling = true
        clearTimeout(deadline)
        setTimeout(finish, 200)
      }
    })
    ws.on('error', fail)
  })
const eventsOf = (msgs: any[]) => msgs.flatMap((m) => m.events ?? [])

test('a window that reconnects gets only the events it missed', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const ws = pilot.url.replace('http', 'ws')
  try {
    const lines = readFileSync(join(root, 'jobs', 'live', 'journal.jsonl'), 'utf8').trim().split('\n').length
    const all = eventsOf(await listen(`${ws}ws?job=live`, (got) => eventsOf(got).length >= lines))
    assert.ok(all.length >= 2)
    assert.equal(all.length, lines, 'the whole journal arrives')
    const rest = eventsOf(await listen(`${ws}ws?job=live&after=${all[0].seq}`, (got) => eventsOf(got).length >= lines - 1))
    assert.deepEqual(rest, all.slice(1))
  } finally {
    await pilot.close()
  }
})

test('the live socket sends the job list, the queue and the billing, then each change', async () => {
  const pilot = await startPilotServer({ root, port: 0 })
  const late = new Journal(join(root, 'jobs', 'late', 'journal.jsonl'))
  const hasLate = (m: any) => m.type === 'jobs' && m.data.some((j: { jobId: string }) => j.jobId === 'late')
  try {
    // The new job is written once the socket is open, so it comes as a change.
    const msgs = await listen(`${pilot.url.replace('http', 'ws')}ws?live=1`, (got) => got.length >= 3 && got.some(hasLate), () =>
      late.append('job.created', { jobId: 'late', scan: '/s.stl', units: 'mm' }),
    )
    assert.deepEqual(msgs.slice(0, 3).map((m) => m.type).sort(), ['billing', 'jobs', 'queue'])
    const lists = msgs.filter((m) => m.type === 'jobs')
    assert.ok(hasLate(lists.at(-1)), 'the new job is pushed')
  } finally {
    await pilot.close()
  }
})

test('the intake drafts a brief from the uploaded scan and the line, and keeps no copy of the scan', async () => {
  const seen: { scan?: string; bytes?: string; line?: string; profile?: string | null; auth?: string | null } = {}
  const intake = async (scan: string, line: string, profile: string | null, auth: string | null) => {
    Object.assign(seen, { scan, bytes: readFileSync(scan, 'utf8'), line, profile, auth })
    return { brief: 'Cache de pompe.', questions: [{ question: 'Symétrique en X = 0 ?', options: ['oui', 'non'], answer: 'oui' }], views: null }
  }
  const pilot = await startPilotServer({ root, port: 0, intake, profiles: [{ name: 'usine', label: 'Usinée', tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }] })
  const port = Number(new URL(pilot.url).port)
  const bin = { 'content-type': 'application/octet-stream', origin: `http://127.0.0.1:${port}` }
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/intake?name=pompe.stl&profile=usine&line=${encodeURIComponent('cache de pompe')}`, { method: 'POST', headers: bin, body: 'solid x' })
    assert.equal(r.status, 200)
    assert.equal((await r.json()).brief, 'Cache de pompe.')
    assert.deepEqual([seen.bytes, seen.line, seen.profile], ['solid x', 'cache de pompe', 'usine'])
    assert.equal(existsSync(seen.scan!), false, 'the scan copy is gone once drafted')
    assert.equal(await post(port, '/api/intake?name=pompe.stl', 'x', { ...bin, origin: 'http://evil.example' }), 403)
    assert.equal(await post(port, '/api/intake?name=pompe.txt', 'x', bin), 400)
    assert.equal(await post(port, '/api/intake?name=pompe.stl&profile=nope', 'x', bin), 400)
    assert.equal(await post(port, '/api/intake?name=pompe.stl&auth=free', 'x', bin), 400)
    assert.equal(await post(port, '/api/intake?name=pompe.stl', '', bin), 400, 'an empty scan')
    // A restart drafts from the job's own scan, read where it is: nothing is sent, nothing is copied.
    const scan = join(root, 'kept.stl')
    writeFileSync(scan, 'solid kept')
    new Journal(join(root, 'jobs', 'restarted', 'journal.jsonl')).append('job.created', { jobId: 'restarted', scan, units: 'mm' })
    assert.equal(await post(port, '/api/intake?job=restarted&line=again&auth=subscription', '', bin), 200)
    assert.deepEqual([seen.scan, seen.bytes, seen.line, seen.auth], [scan, 'solid kept', 'again', 'subscription'])
    assert.ok(existsSync(scan), 'the job keeps its scan')
    assert.equal(await post(port, '/api/intake?job=waiting', '', bin), 404, 'a job whose scan is not there')
    assert.equal(await post(port, '/api/intake?job=..', '', bin), 404)
    assert.equal(await post(port, '/api/intake?job=restarted', '', { origin: `http://127.0.0.1:${port}` }), 403, 'without the type that needs a preflight')
  } finally {
    await pilot.close()
  }
})

test('an ended job is told by its final validation, a running one by its last snapshot', async () => {
  const j = new Journal(join(root, 'jobs', 'fit', 'journal.jsonl'))
  j.append('job.created', { jobId: 'fit', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('snapshot.created', { n: 1, afterTool: 't', dir: '', model: null, project: null, features: [], metrics: { withinPct: 74.3, tolerance: 0.2 }, scanPose: null })
  j.append('validation.result', { metrics: { withinPct: 70.5 }, met: false, failed: [], profile: 'p', criteria: { tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }, phase: 'final', iteration: 0 })
  const pilot = await startPilotServer({ root, port: 0 })
  const fit = async () => {
    const s = ((await (await fetch(`${pilot.url}api/jobs`)).json()) as { jobId: string; withinPct: number | null; tolerance: number | null }[]).find((x) => x.jobId === 'fit')!
    return [s.withinPct, s.tolerance]
  }
  try {
    assert.deepEqual(await fit(), [74.3, 0.2])
    j.append('job.finished', { status: 'needs_review', step: 'm.step', project: 'p.json', durationMs: 1, criteriaMet: false })
    assert.deepEqual(await fit(), [70.5, 0.1])
  } finally {
    await pilot.close()
  }
})

test('the regions of a job: none before Analyze left any, then the list and one region id per scan vertex', async () => {
  const dir = join(root, 'jobs', 'regions')
  const scan = join(root, 'block.stl')
  writeFileSync(scan, binaryStl(block(40, 20, 12)))
  const j = new Journal(join(dir, 'journal.jsonl'))
  j.append('job.created', { jobId: 'regions', scan, units: 'mm' })
  const pilot = await startPilotServer({ root, port: 0 })
  const get = (file: string) => fetch(`${pilot.url}api/jobs/regions/${file}`)
  try {
    assert.deepEqual([(await get('regions.json')).status, (await get('regions.bin')).status], [404, 404], 'a job made before regions, or not analysed yet')
    const top = { id: 1, type: 'plane', sigma: 0.01, area: 800, box: { min: [0, 0, 11], max: [40, 20, 13] }, from: [4], point: [0, 0, 12], axis: [0, 0, 1] }
    writeFileSync(join(dir, 'regions.json'), JSON.stringify([top]))
    assert.deepEqual(await (await get('regions.json')).json(), [top])
    const mesh = Buffer.from(await (await fetch(`${pilot.url}api/jobs/regions/scan.bin`)).arrayBuffer())
    const count = mesh.readUInt32LE(0)
    const bin = await get('regions.bin')
    assert.equal(bin.status, 200)
    const ids = new Uint16Array(await bin.arrayBuffer())
    assert.equal(ids.length, count, 'one id per vertex of scan.bin')
    const z = (i: number) => mesh.readFloatLE(8 + 12 * i + 8)
    const taken = [...ids].flatMap((id, i) => (id === 1 ? [z(i)] : []))
    assert.ok(taken.length > 100 && taken.every((v) => v === 12), `the top face's vertices: ${taken.length}`)
    assert.ok([...ids].every((id, i) => id === 0 || z(i) === 12), 'nothing else is taken')
  } finally {
    await pilot.close()
  }
})
