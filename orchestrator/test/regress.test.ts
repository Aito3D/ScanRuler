// SPDX-License-Identifier: AGPL-3.0-only
// The regression set's fixtures and its table; and where sync:check reads the pin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { benchFromJob, compareRegress, fixtureSet, referenceChecks, regressTable, resultReadings, SYNTHETIC, type RegressResult } from '../src/regress.ts'
import { Journal } from '../src/journal.ts'
import { upstreamStatus } from '../src/sync-check.ts'
import { readPin, type RunMetrics } from '../src/metrics.ts'
import { REPO } from '../src/upstream-adapter/index.ts'

test('the fixture set: the synthetic parts with their expectations, then the scans in the folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-regress-'))
  writeFileSync(join(dir, 'bracket.stl'), 'solid')
  writeFileSync(join(dir, 'CAP.PLY'), 'ply')
  writeFileSync(join(dir, 'gear.obj'), 'o')
  writeFileSync(join(dir, 'notes.txt'), 'not a scan')
  mkdirSync(join(dir, 'old.stl.d'))
  writeFileSync(join(dir, 'expectations.json'), JSON.stringify({ bracket: { status: 'needs_review', holes: 2 }, 'gear.obj': { profile: 'fonderie' } }))
  const set = fixtureSet(dir)
  const synthetic = set.slice(0, 4)
  assert.deepEqual(synthetic.map((f) => f.name), ['block-40x20x12', 'stepped-shaft', 'plate-hole', 'block-varying-round'])
  for (const f of synthetic) {
    assert.deepEqual(f.expect, SYNTHETIC[f.name])
    assert.equal(f.path, join(dir, 'synthetic', `${f.name}.stl`))
    assert.ok(existsSync(f.path), 'written for the run')
  }
  const own = Object.fromEntries(set.slice(4).map((f) => [f.name, f]))
  assert.deepEqual(Object.keys(own).sort(), ['CAP', 'bracket', 'gear'], 'scans only, whatever the case of the extension')
  assert.deepEqual(own.bracket.expect, { status: 'needs_review', holes: 2 }, 'by name')
  assert.deepEqual(own.gear.expect, { profile: 'fonderie' }, 'by file name')
  assert.deepEqual(own.CAP.expect, { status: 'done' }, 'none given: expected done')
  assert.equal(own.CAP.path, join(dir, 'CAP.PLY'))
})

test('the fixture set without expectations.json expects every own scan done', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-regress-'))
  writeFileSync(join(dir, 'a.obj'), 'x')
  writeFileSync(join(dir, 'b.3mf'), 'x')
  assert.deepEqual(fixtureSet(dir).slice(4), [{ name: 'a', path: join(dir, 'a.obj'), expect: { status: 'done' } }], 'no 3MF: Eitri cannot measure it')
})

const metrics = (o: Partial<RunMetrics> = {}): RunMetrics => ({
  ts: 't',
  jobId: 'j',
  scan: '/s.stl',
  attempt: 1,
  mode: 'fresh',
  agent: 'mock',
  model: null,
  profile: 'usine',
  status: 'done',
  reason: null,
  criteriaMet: true,
  failed: [],
  withinPct: 97.25,
  turns: 12,
  tokens: { input: 1000, output: 500, cacheRead: 40_000, cacheCreation: 0 },
  costUsd: 1.234,
  durationMs: 61_400,
  agentSessions: 1,
  accepted: false,
  upstream: { appVersion: null, pinned: null },
  ...o,
})

test('the table: one row per fixture, then what broke', () => {
  const results: RegressResult[] = [
    { fixture: 'block-40x20x12', ok: true, checks: [{ what: 'status', ok: true, got: 'done', want: 'done' }], metrics: metrics() },
    {
      fixture: 'plate-hole',
      ok: false,
      checks: [
        { what: 'status', ok: false, got: 'needs_review', want: 'done' },
        { what: 'holes in the graph', ok: false, got: 0, want: 1 },
      ],
      metrics: metrics({ status: 'needs_review', criteriaMet: false, failed: ['within', 'volume'], withinPct: null, costUsd: null, tokens: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0 } }),
    },
    { fixture: 'crashed', ok: false, checks: [{ what: 'not failed', ok: false, got: 'failed', want: '≠ failed' }], metrics: null },
  ]
  const lines = regressTable(results).split('\n')
  const cols = (l: string) => l.trim().split(/\s{2,}/)
  assert.deepEqual(cols(lines[0]), ['fixture', 'status', 'criteria', 'within', 'turns', 'tokens', 'cost', 'time', 'sessions'])
  assert.deepEqual(cols(lines[1]), ['ok', 'block-40x20x12', 'done', 'met', '97.3 %', '12', '42k', '$1.23', '61 s', '1'])
  assert.deepEqual(cols(lines[2]), ['FAIL', 'plate-hole', 'needs_review', 'not met (within, volume)', '-', '12', '15', '-', '61 s', '1'])
  assert.deepEqual(cols(lines[3]), ['FAIL', 'crashed', '?', '-', '-', '0', '0', '-', '-', '0'])
  // Columns line up: every row is padded to the widest cell.
  assert.equal(lines[1].indexOf('block'), lines[2].indexOf('plate'))
  assert.deepEqual(lines.slice(4), [
    '',
    'What broke:',
    '  plate-hole: status: got "needs_review", want "done"',
    '  plate-hole: holes in the graph: got 0, want 1',
    '  crashed: not failed: got "failed", want "≠ failed"',
  ])
})

test('an all-green table has no "What broke" section', () => {
  const t = regressTable([{ fixture: 'a', ok: true, checks: [], metrics: metrics({ criteriaMet: null }) }])
  assert.equal(t.split('\n').length, 2)
  assert.doesNotMatch(t, /What broke/)
  assert.match(t.split('\n')[1], /^ok\s+a\s+done\s+-\s/)
  assert.equal(regressTable([]).split('\n').length, 1, 'just the head')
})

test('sync:check reads the pin and the app version, and counts nothing it cannot know', () => {
  const s = upstreamStatus()
  const pin = readPin()
  assert.equal(s.pinned, pin?.commit ?? null)
  assert.equal(s.pinnedVersion, pin?.appVersion ?? null)
  assert.equal(s.appVersion, JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version)
  for (const n of [s.heldSincePin, s.behindUpstream]) assert.ok(Number.isNaN(n) || (Number.isInteger(n) && n >= 0), String(n))
  if (!s.held) assert.ok(Number.isNaN(s.heldSincePin), 'no upstream branch: no count')
})

test('a real job becomes a fixture: its scan, profile, brief and notes, and its result as the reference', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-bench-'))
  const dir = join(root, 'fixtures')
  mkdirSync(dir)
  const scan = join(root, 'taken.stl')
  writeFileSync(scan, 'solid')
  const j = new Journal(join(root, 'jobs', 'J1', 'journal.jsonl'))
  j.append('job.created', { jobId: 'J1', scan, units: 'mm', source: 'cap batterie.stl' })
  j.append('job.profile_set', { profile: 'fonderie' })
  j.append('job.brief_set', { text: 'battery cover' })
  j.append('note.created', { noteId: 'n1', text: 'add 1 mm fillets', priority: 'correction', anchor: { kind: 'part' } })
  j.append('note.created', { noteId: 'n2', text: 'make this face flat', priority: 'correction', anchor: { kind: 'region', point: [1, 2, 3], radius: 4 } })
  j.append('note.created', { noteId: 'n3', text: 'not done', priority: 'correction', anchor: { kind: 'region', point: [9, 9, 9], radius: 1 } })
  j.append('note.resolved', { noteId: 'n2', outcome: 'applied', reply: '' })
  j.append('note.resolved', { noteId: 'n3', outcome: 'declined', reply: '' })
  j.append('validation.result', { metrics: { withinPct: 88.5, p99: 0.7, volumeErrorPct: 1.2 }, met: false, failed: [], profile: 'fonderie', criteria: { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 }, phase: 'final', iteration: 0 } as any)
  // Every run's sessions, from the journal: metrics.jsonl misses a run that ended without its record.
  j.append('usage.recorded', { usage: { input_tokens: 0, output_tokens: 0 }, turn: 40, total: true, costUsd: 3.5 })
  j.append('usage.recorded', { usage: { input_tokens: 0, output_tokens: 0 }, turn: 10, total: true, costUsd: 1 })
  const path = benchFromJob('J1', root, dir)
  assert.equal(path, join(dir, 'cap_batterie.stl'))
  assert.equal(readFileSync(path, 'utf8'), 'solid')
  const e = JSON.parse(readFileSync(join(dir, 'expectations.json'), 'utf8')).cap_batterie
  assert.equal(e.profile, 'fonderie')
  assert.match(e.brief, /^battery cover\n\nWhat the person asked for .*:\n- add 1 mm fillets\n- make this face flat\n- not done$/s)
  // Where an applied note was, so the run excuses that place as the job did; a declined note excuses nothing.
  assert.deepEqual(e.excuses, [{ point: [1, 2, 3], radius: 4, why: 'make this face flat' }])
  assert.deepEqual(e.reference, { withinPct: 88.5, p99: 0.7, volumeErrorPct: 1.2, costUsd: 4.5, turns: 50 })
})

test('two runs of the set compared per fixture', () => {
  const r = (withinPct: number, costUsd: number, turns: number) => ({ results: [{ fixture: 'cap', ok: true, checks: [], metrics: { withinPct, costUsd, turns, durationMs: 600_000 } as RunMetrics }] })
  const out = compareRegress(r(80, 10, 100), r(85.5, 4, 60))
  assert.match(out, /cap +80\.0 % → 85\.5 % \(\+5\.5 %\) +10\.00 \$ → 4\.00 \$ \(-6\.00 \$\) +100 → 60 +10\.0 min → 10\.0 min/)
})

test('two runs compared say when each model got close and after how many readings; an older run says neither', () => {
  const r = (m: Partial<RunMetrics>) => ({ results: [{ fixture: 'cap', ok: true, checks: [], metrics: { withinPct: 80, costUsd: 1, turns: 1, durationMs: 60_000, ...m } as RunMetrics }] })
  assert.match(compareRegress(r({ roughModelMs: 720_000, readsBeforeRough: 75 }), r({ roughModelMs: 480_000, readsBeforeRough: 20 })), /rough model +reads *\n.*12\.0 min → 8\.0 min +75 → 20/)
  assert.match(compareRegress(r({}), r({ roughModelMs: 480_000, readsBeforeRough: 20 })), /- → 8\.0 min +- → 20/)
})

test('a run set against its job: within, p99, volume error and feature count, each with a small margin', () => {
  const ref = { withinPct: 90, p99: 0.5, volumeErrorPct: 1, features: 20, costUsd: 3 }
  const ok = (got: Parameters<typeof referenceChecks>[0]) => Object.fromEntries(referenceChecks(got, ref).map((c) => [c.what, c.ok]))
  assert.deepEqual(ok({ withinPct: 88.5, p99: 0.58, volumeErrorPct: 1.9, features: 26 }), { 'within vs the job': true, 'p99 vs the job': true, 'volume error vs the job': true, 'features vs the job': true }, 'within the margins')
  assert.deepEqual(ok({ withinPct: 87.5, p99: 0.65, volumeErrorPct: 2.5, features: 13 }), { 'within vs the job': false, 'p99 vs the job': false, 'volume error vs the job': false, 'features vs the job': false })
  assert.equal(ok({ features: 27 })['features vs the job'], false, 'far more features is no better a model')
  assert.deepEqual(referenceChecks({ withinPct: 50 }, {}), [], 'nothing to compare without a reference reading')
})

test('the reference is the result: the chosen snapshot when the person took one, with the validation made just before it', () => {
  let seq = 0
  const ev = (type: string, data: unknown) => ({ seq: ++seq, ts: 't', type, data }) as never
  const snap = (n: number, features: number) => ev('snapshot.created', { n, afterTool: 'checkpoint', dir: '/d', model: null, project: `/p${n}`, features: Array.from({ length: features }, (_, i) => ({ name: `F${i}` })), metrics: null, scanPose: null })
  const val = (withinPct: number, phase: string) => ev('validation.result', { metrics: { withinPct, p99: 0.4, volumeErrorPct: 0.5 }, met: false, failed: [], profile: 'usine', criteria: {}, phase, iteration: 0 })
  const events = [ev('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' }), val(80, 'checkpoint'), snap(1, 5), val(85, 'checkpoint'), snap(2, 8), val(70, 'final'), ev('job.finished', { status: 'needs_review', step: '/s', project: '/p', durationMs: 1 })]
  assert.deepEqual(resultReadings(events), { withinPct: 70, p99: 0.4, volumeErrorPct: 0.5, features: 8 }, 'the run’s own result: its final validation, its last model')
  events.push(ev('job.result_chosen', { n: 1, step: '/s1', project: '/p1' }), ev('job.approved', {}))
  assert.deepEqual(resultReadings(events), { withinPct: 80, p99: 0.4, volumeErrorPct: 0.5, features: 5 }, 'checkpoint 1 and its own validation')
})

test('a job costs every run of it: sessions at the CLI total, a session cut short at its turns and the configured price', async () => {
  const { journalSpend } = await import('../src/regress.ts')
  const pricing = { currency: 'USD', models: { m: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } } }
  let seq = 0
  const use = (data: Record<string, unknown>) => ({ seq: seq++, ts: '2026-01-01T00:00:00Z', type: 'usage.recorded', data: { usage: { input_tokens: 1, output_tokens: 0 }, model: 'm', turn: 1, ...data } }) as never
  const events = [
    use({}), use({}), use({ total: true, turn: 2, costUsd: 5 }), // reported by the CLI
    use({}), use({}), use({}), use({ total: true, turn: 0, usage: { input_tokens: 0, output_tokens: 0 } }), // cut short: no total of its own
    use({}), // still running
  ]
  assert.deepEqual(journalSpend(events, pricing), { costUsd: 5 + 3 + 1, turns: 2 + 3 + 1 })
})
