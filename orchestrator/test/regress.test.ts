// SPDX-License-Identifier: AGPL-3.0-only
// The regression set's fixtures and its table; and where sync:check reads the pin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureSet, regressTable, SYNTHETIC, type RegressResult } from '../src/regress.ts'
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
  const synthetic = set.slice(0, 3)
  assert.deepEqual(synthetic.map((f) => f.name), ['block-40x20x12', 'stepped-shaft', 'plate-hole'])
  for (const f of synthetic) {
    assert.deepEqual(f.expect, SYNTHETIC[f.name])
    assert.equal(f.path, join(dir, 'synthetic', `${f.name}.stl`))
    assert.ok(existsSync(f.path), 'written for the run')
  }
  const own = Object.fromEntries(set.slice(3).map((f) => [f.name, f]))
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
  assert.deepEqual(fixtureSet(dir).slice(3), [{ name: 'a', path: join(dir, 'a.obj'), expect: { status: 'done' } }], 'no 3MF: Eitri cannot measure it')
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
  corrections: { tried: 0, kept: 0 },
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
