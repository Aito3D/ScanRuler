// SPDX-License-Identifier: AGPL-3.0-only
// Crash safety and concurrency: torn lines, job ownership, slots, unique names.
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal, JOB_ID, applyEvent, cachedJobState, jobState, readJournal } from '../src/journal.ts'
import { appendRequest, parseRequest, watchInbox } from '../src/inbox.ts'
import { jobOwner, recoverJob, startedAt } from '../src/run.ts'
import { Queue } from '../src/queue.ts'
import { loadConfig, saveSettings } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'
import { startPilotServer } from '../src/pilot-server.ts'
import { limiter } from '../src/mesh-worker.ts'
import { CREDIT_EXHAUSTED, outOfQuota } from '../src/agent.ts'
import { creditsLeft, writeBilling } from '../src/billing.ts'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `eitri-${p}-`))

test('a torn last line is ended before the next append, in the journal and the inbox', () => {
  const dir = tmp('torn')
  const path = join(dir, 'journal.jsonl')
  const j = new Journal(path)
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  appendFileSync(path, '{"seq":2,"ts":"x","ty')
  new Journal(path).append('stage.started', { stage: 'ingest' })
  assert.deepEqual(readJournal(path).map((e) => e.type), ['job.created', 'stage.started'])

  const inbox = join(dir, 'inbox.jsonl')
  writeFileSync(inbox, '{"rid":"half')
  appendRequest(inbox, parseRequest({ type: 'pause' }))
  assert.equal(JSON.parse(readFileSync(inbox, 'utf8').split('\n')[1]).type, 'pause')
})

test('job ids: no . or .., one pattern', () => {
  for (const ok of ['20260101-part', 'a.b-c_d', '.hidden']) assert.ok(JOB_ID.test(ok), ok)
  for (const bad of ['.', '..', '...', 'a/b', '', 'a b']) assert.ok(!JOB_ID.test(bad), bad)
})

test('the cached job state follows each append', () => {
  const path = join(tmp('cache'), 'journal.jsonl')
  const j = new Journal(path)
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  assert.equal(cachedJobState(path).status, 'queued')
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  assert.equal(cachedJobState(path).status, 'running')
})

test('a job recovered while paused stays paused', () => {
  const s = jobState([
    { seq: 1, ts: 't', type: 'job.created', data: { jobId: 'j', scan: '/s', units: 'mm' } },
    { seq: 2, ts: 't', type: 'job.started', data: { mode: 'fresh', attempt: 1 } },
    { seq: 3, ts: 't', type: 'job.paused', data: {} },
    { seq: 4, ts: 't', type: 'job.recovered', data: { fromSnapshot: null, project: null } },
  ] as never)
  assert.equal(s.status, 'paused')
})

test('a resume waits for a free slot', () => {
  const dir = tmp('resume')
  const inbox = join(dir, 'inbox.jsonl')
  const journal = new Journal(join(dir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  journal.append('job.paused', {})
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  let free = false
  appendRequest(inbox, parseRequest({ type: 'resume' }))
  const stop = watchInbox(inbox, journal, live, 10_000, () => free)
  assert.equal(live.status, 'paused', 'every slot taken: still paused')
  free = true
  stop()
  assert.equal(live.status, 'running', 'resumed once a slot freed')
  assert.equal(journal.events().filter((e) => e.type === 'job.resumed').length, 1)
})

/** A paused job whose runtime.json names a live process (the test runner's parent) with its true start time. */
function ownedPausedJob(root: string) {
  const jobId = 'j1'
  const dir = join(root, 'jobs', jobId)
  const j = new Journal(join(dir, 'journal.jsonl'))
  j.append('job.created', { jobId, scan: join(root, 's.stl'), units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('job.paused', {})
  writeFileSync(join(dir, 'runtime.json'), JSON.stringify({ pid: process.ppid, start: startedAt(process.ppid), pids: [], starts: {} }))
  return { jobId, dir }
}

test('a job another live process runs is not recovered; a dead or reused pid is', async () => {
  const root = tmp('owner')
  const { jobId, dir } = ownedPausedJob(root)
  assert.equal(jobOwner(dir), process.ppid)
  await assert.rejects(recoverJob(jobId, { agent: 'mock', auth: 'subscription', root }), /still run by process/)
  // Same pid, another start time: a later process given the same pid after a reboot.
  writeFileSync(join(dir, 'runtime.json'), JSON.stringify({ pid: process.ppid, start: 'Thu Jan  1 00:00:00 1970' }))
  assert.equal(jobOwner(dir), null)
  writeFileSync(join(dir, 'runtime.json'), JSON.stringify({ pid: process.pid, start: startedAt(process.pid) }))
  assert.equal(jobOwner(dir), null, 'this process owns it')
})

test('a paused job that cannot start is failed, not left paused forever', async () => {
  const root = tmp('fail-paused')
  const { jobId } = ownedPausedJob(root)
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  await (q as unknown as { runOne(id: string, recover: boolean): Promise<void> }).runOne(jobId, true)
  assert.equal(jobState(readJournal(join(root, 'jobs', jobId, 'journal.jsonl'))).status, 'failed')
})

test('two scans of one name in the same second get two places', () => {
  const root = tmp('taken')
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  const a = q.takenPath('part.stl')
  const b = q.takenPath('part.stl')
  assert.notEqual(a, b)
  assert.ok(existsSync(a) && existsSync(b), 'each reserved')
})

test('a stale serve.lock is taken over', async () => {
  const root = tmp('lock')
  mkdirSync(join(root, 'jobs'))
  // A child spawned and reaped: its pid is surely dead (999999 may be alive on some systems).
  writeFileSync(join(root, 'jobs', 'serve.lock'), String(spawnSync(process.execPath, ['-e', '']).pid))
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, pollMs: 50, config: loadConfig(NO_LOCAL) })
  q.start()
  assert.equal(readFileSync(join(root, 'jobs', 'serve.lock'), 'utf8').split(' ')[0], String(process.pid))
  await q.stop()
})

test('the limiter runs at most n tasks at once, all of them in the end', async () => {
  const inTurn = limiter(2)
  let now = 0
  let most = 0
  const done = await Promise.all(
    [1, 2, 3, 4, 5].map((i) =>
      inTurn(async () => {
        most = Math.max(most, ++now)
        await new Promise((r) => setTimeout(r, 5))
        now--
        return i
      }),
    ),
  )
  assert.equal(most, 2)
  assert.deepEqual(done, [1, 2, 3, 4, 5])
})

test('credit exhausted: the API words only, not any mention of billing', () => {
  assert.ok(CREDIT_EXHAUSTED.test('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing'))
  assert.ok(!CREDIT_EXHAUSTED.test('Modelled the billing-machine bracket as asked.'))
})

test('a usage limit is out of quota under either billing, a dry key only under the key', () => {
  const limit = "You've hit your Fable limit · resets 2pm (Pacific/Tahiti). Switch to another model, or manage usage credits"
  assert.ok(outOfQuota(limit, 'subscription'))
  assert.ok(outOfQuota(limit, 'api_key'))
  assert.ok(outOfQuota('Your credit balance is too low', 'api_key'))
  assert.ok(!outOfQuota('Your credit balance is too low', 'subscription'))
  assert.ok(!outOfQuota('The hole hit its depth limit at 12 mm.', 'subscription'))
})

test('API spend follows a journal that grows, cached between asks', () => {
  const root = tmp('spend')
  writeBilling(root, { defaultAuth: null, credits: { balanceUsd: 10, asOf: '2000-01-01T00:00:00Z' } })
  const j = new Journal(join(root, 'jobs', 'j1', 'journal.jsonl'))
  j.append('job.started', { mode: 'fresh', attempt: 1, auth: 'api_key' })
  const usage = { input_tokens: 1, output_tokens: 1 }
  j.append('usage.recorded', { usage, turn: 1, total: true, costUsd: 2 })
  assert.equal(creditsLeft(root)!.leftUsd, 8)
  j.append('usage.recorded', { usage, turn: 1, total: true, costUsd: 3 })
  assert.equal(creditsLeft(root)!.leftUsd, 5)
})

test('a control the job would ignore is answered 409, so the window takes it back', async () => {
  const root = tmp('control')
  const j = new Journal(join(root, 'jobs', 'live', 'journal.jsonl'))
  j.append('job.created', { jobId: 'live', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  const pilot = await startPilotServer({ root, port: 0 })
  const send = async (type: string) =>
    (await fetch(`${pilot.url}api/jobs/live/control`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(pilot.url).origin }, body: JSON.stringify({ type }) })).status
  try {
    assert.equal(await send('resume'), 409, 'running: nothing to resume')
    assert.equal(await send('pause'), 202)
    j.append('job.paused', {})
    assert.equal(await send('pause'), 409, 'paused already')
    assert.equal(await send('resume'), 202)
    assert.equal(await send('stop'), 202)
    j.append('job.stop_requested', {})
    assert.equal(await send('stop'), 409, 'stop asked already')
    assert.equal(await send('accept'), 202, 'a plain stop may still be accepted')
    j.append('job.stop_requested', { accepted: true })
    assert.equal(await send('accept'), 409, 'accepted already')
  } finally {
    await pilot.close()
  }
})

test('settings saves never change the profile list the window validates against', () => {
  const c = loadConfig(NO_LOCAL)
  const before = Object.keys(c.profiles)
  saveSettings(c, { profiles: { rogue: { tolerance: 9 } } }, join(tmp('settings'), 'config.local.json'))
  assert.deepEqual(Object.keys(c.profiles), before, 'profiles are config-file only: the list cli.ts hands the server at start stays current')
})

test('a start time reads the same whatever the locale and zone of the shell that asks', () => {
  const was = { TZ: process.env.TZ, LC_ALL: process.env.LC_ALL }
  try {
    process.env.TZ = 'Asia/Tokyo'
    process.env.LC_ALL = 'fr_FR.UTF-8'
    const a = startedAt(process.pid)
    process.env.TZ = 'America/New_York'
    process.env.LC_ALL = 'C'
    assert.equal(startedAt(process.pid), a)
    assert.match(a ?? '', /^[A-Z][a-z]{2} [A-Z][a-z]{2} /, `C locale day and month: ${a}`)
  } finally {
    for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})
