// SPDX-License-Identifier: AGPL-3.0-only
// The per-version benchmark: what is read off a journal, how two versions are set side by side, and a bench that
// stopped going on where it was.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { Journal, type JournalEvent } from '../src/journal.ts'
import type { RegressResult } from '../src/regress.ts'
import { BENCH_SCANS, benchReport, benchRun, versionBench, type BenchRun, type BenchVersion } from '../src/version-bench.ts'

const config = loadConfig('/nowhere/config.local.json')

test('a run is read off its journal: time per stage, and each tool with its calls, time, failures and answers', () => {
  let seq = 0
  const at = (s: number, type: string, data: unknown) => ({ seq: ++seq, ts: new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString(), type, data }) as JournalEvent
  const call = (s: number, id: number, tool: string, ms: number, ok = true, args: unknown = {}) => [at(s, 'tool.called', { id, tool, args, by: 'agent' }), at(s + ms / 1000, 'tool.result', { id, tool, ok, ms, text: 'abcd', truncated: false, images: 0 })]
  const events = [
    at(0, 'job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' }),
    at(0, 'job.started', { mode: 'fresh', attempt: 1 }),
    at(0, 'stage.started', { stage: 'study' }),
    ...call(1, 1, 'section_cut', 2000),
    ...call(4, 2, 'section_cut', 5000, false),
    at(10, 'stage.finished', { stage: 'study', ok: true }),
    at(12, 'stage.started', { stage: 'build' }),
    ...call(13, 3, 'scanruler_batch', 3000, true, { calls: [{ tool: 'section_cut', args: {} }, { tool: 'reverse_feature_add', args: {} }] }),
    at(20, 'validation.result', { metrics: { withinPct: 90, p99: 0.4, volumeErrorPct: 1 }, met: true, failed: [], profile: 'fonderie', criteria: { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 }, phase: 'final', iteration: 0 }),
    // Never said finished: the next stage closes it.
    at(30, 'stage.started', { stage: 'study' }),
    at(34, 'usage.recorded', { usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, model: 'm', turn: 1 }),
    at(34, 'usage.recorded', { usage: { input_tokens: 10, output_tokens: 5 }, model: 'm', turn: 1, total: true, costUsd: 2.5 }),
    at(35, 'job.finished', { status: 'done', step: '/a', project: '/b', durationMs: 1, reason: 'no /Users/me/x.stl there' }),
  ]
  const r = benchRun(events, { scan: 's', run: 1, status: 'done', load: 3, job: 'j' }, config.pricing)
  assert.deepEqual(r.stages, { study: 15_000, build: 18_000 }, 'a stage entered twice is summed, the last one ends with the job')
  assert.deepEqual(r.tools, {
    section_cut: { calls: 2, grouped: 1, ms: 7000, maxMs: 5000, failed: 1, chars: 8 },
    scanruler_batch: { calls: 1, grouped: 0, ms: 3000, maxMs: 3000, failed: 0, chars: 4 },
    reverse_feature_add: { calls: 0, grouped: 1, ms: 0, maxMs: 0, failed: 0, chars: 0 },
  })
  assert.deepEqual([r.withinPct, r.p99, r.volumeErrorPct, r.durationMs, r.roughModelMs, r.readsBeforeRough, r.costUsd, r.turns, r.tokens], [90, 0.4, 1, 35_000, 20_000, 3, 2.5, 1, 115])
  assert.equal(r.reason, 'no <path> there')
  assert.doesNotMatch(JSON.stringify(r), /\/s\.stl|Users/, 'no path of this machine in a file kept in git')
})

const run = (scan: string, n: number, o: Partial<BenchRun> = {}): BenchRun => ({ scan, run: n, job: 'j', status: 'needs_review', load: 2, reason: null, withinPct: 90, p99: 0.5, volumeErrorPct: 1, features: 20, durationMs: 600_000, roughModelMs: 300_000, readsBeforeRough: 50, costUsd: 5, tokens: 1_000_000, turns: 40, stages: { build: 400_000 }, tools: { section_cut: { calls: 10, grouped: 5, ms: 20_000, maxMs: 4000, failed: 0, chars: 100 } }, ...o })
const version = (label: string, runs: BenchRun[], o: Partial<BenchVersion> = {}): BenchVersion => ({ label, commit: 'abc', appVersion: '1', date: '2026-01-01T00:00:00Z', settings: { agent: { model: 'm', effort: null } }, scans: { a: 'h' }, runs, ...o })
const line = (report: string, start: RegExp) => report.split('\n').find((l) => start.test(l.trim())) ?? ''

test('two versions side by side: the middle run, better or worse only when their runs do not overlap', () => {
  const mins = (...m: number[]) => m.map((x, i) => run('a', i + 1, { durationMs: x * 60_000 }))
  const before = version('v1', mins(10, 11, 60))
  assert.match(line(benchReport(version('v2', mins(6, 7, 8)), before), /^total time/), /11\.0 → 7\.0 min +\(-36 %\) +better/)
  assert.match(line(benchReport(version('v2', mins(70, 80, 90)), before), /^total time/), /worse/)
  const mixed = line(benchReport(version('v2', mins(6, 7, 12)), before), /^total time/)
  assert.match(mixed, /within the spread/)
  assert.doesNotMatch(mixed, /better|worse/)
  assert.doesNotMatch(line(benchReport(version('v2', mins(6)), before), /^total time/), /better|worse/, 'one run says nothing')
  const up = (...w: number[]) => w.map((withinPct, i) => run('a', i + 1, { withinPct }))
  assert.match(line(benchReport(version('v2', up(95, 96, 97)), version('v1', up(90, 91, 92))), /^within/), /better/, 'more within is better')
  assert.match(line(benchReport(version('v2', mins(6, 7, 8))), /^total time/), /7\.0 min +6\.0 to 8\.0/, 'the first version alone: its middle and its range')
})

test('stages and tools are summed over the scans, run by run', () => {
  const runs = (ms: number) => [1, 2, 3].flatMap((n) => ['a', 'b'].map((scan) => run(scan, n, { stages: { build: ms + n * 1000 }, tools: { section_cut: { calls: 10, grouped: 5, ms, maxMs: ms / 2, failed: 1, chars: 100 } } })))
  const report = benchReport(version('v2', runs(30_000)), version('v1', runs(60_000)))
  assert.match(line(report, /^build/), /124 → 64 s +\(-48 %\) +better/)
  assert.match(line(report, /^section_cut/), /30 → 30 +120 → 60 s +\(-50 %\) +better +30 → 15 s +2 → 2/)
})

test('a tool one version never called counts as none there, not as unknown', () => {
  const none = [1, 2].map((n) => run('a', n, { tools: {} }))
  assert.match(line(benchReport(version('v2', none), version('v1', [run('a', 1), run('a', 2)])), /^section_cut/), /15 → 0 +20 → 0 s/)
})

test('a change too small to show is not given a share; how busy the machine was stands beside the times', () => {
  const tiny = (ms: number) => [1, 2].map((n) => run('a', n, { load: ms, tools: { read_notes: { calls: 1, grouped: 0, ms, maxMs: ms, failed: 0, chars: 1 } } }))
  const report = benchReport(version('v2', tiny(3)), version('v1', tiny(12)))
  assert.doesNotMatch(line(report, /^read_notes/), /%|better/)
  assert.match(line(report, /^machine load/), /12\.0 → 3\.0/)
})

test('a failed run is said, and left out of the middle; changed settings and scans are said first', () => {
  const report = benchReport(
    version('v2', [run('a', 1), run('a', 2, { status: 'failed', reason: 'boom', durationMs: 1 }), run('a', 3)], { settings: { agent: { model: 'n', effort: null } }, scans: { a: 'other' } }),
    version('v1', [run('a', 1), run('a', 2), run('a', 3)]),
  )
  assert.match(report, /1 of 3 runs failed: boom/)
  assert.match(line(report, /^total time/), /10\.0 → 10\.0 min/)
  assert.match(report, /agent\.model: "m" → "n"/)
  assert.match(report, /a: its scan or brief/)
  assert.doesNotMatch(report, /agent\.effort/)
})

/** A stand-in for regress: a job's folder in the root given, as a real run leaves it. */
const fakeRegress = (calls: string[], reason?: (n: number) => string | undefined) => async (o: { only?: string; root?: string; tag?: string }): Promise<RegressResult[]> => {
  assert.ok(!existsSync(join(o.root!, 'jobs', '.cache')), 'the scan is analysed again by every run: its time is measured')
  calls.push(o.only!)
  const why = reason?.(calls.length)
  const jobId = `t-${o.only}-${o.tag}`
  const j = new Journal(join(o.root!, 'jobs', jobId, 'journal.jsonl'))
  mkdirSync(join(o.root!, 'jobs', '.cache'))
  mkdirSync(join(o.root!, 'outbox', jobId), { recursive: true })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('job.finished', { status: 'needs_review', step: '/a', project: '/b', durationMs: 1, ...(why ? { reason: why } : {}) })
  return [{ fixture: o.only!, jobId, ok: true, checks: [], metrics: { jobId, status: 'needs_review', reason: why ?? null, upstream: { appVersion: '9', pinned: null } } as RegressResult['metrics'] }]
}

test('every scan runs as often as asked, its job kept to be looked at; a bench the usage limit stopped goes on where it was', async () => {
  const [dir, root] = [mkdtempSync(join(tmpdir(), 'eitri-vb-')), mkdtempSync(join(tmpdir(), 'eitri-vb-'))]
  const o = { label: 'v1', runs: 2, agent: 'claude' as const, config, dir, root, commit: 'abc', fingerprint: () => 'h' }
  const jobs = (under: string) => readdirSync(join(root, under)).filter((d) => !d.startsWith('.')).sort()
  const first: string[] = []
  await assert.rejects(versionBench({ ...o, regress: fakeRegress(first, (n) => (n === 3 ? 'credit exhausted' : undefined)) }), /usage limit.*same command/s)
  assert.deepEqual(first, BENCH_SCANS, 'one round of every scan before the next')
  assert.equal((JSON.parse(readFileSync(join(dir, 'v1.json'), 'utf8')) as BenchVersion).runs.length, 2, 'the run cut short is not kept')
  assert.deepEqual([jobs('jobs').length, jobs('outbox').length], [2, 2], 'nor shown among the others')
  const rest: string[] = []
  const v = await versionBench({ ...o, regress: fakeRegress(rest) })
  assert.deepEqual(rest, [BENCH_SCANS[2], ...BENCH_SCANS])
  assert.equal(v.runs.length, 6)
  assert.equal(v.appVersion, '9')
  assert.ok(v.runs.every((r) => r.load >= 0))
  const names = [1, 2].flatMap((n) => BENCH_SCANS.map((s) => `t-${s}-v1-run${n}`)).sort()
  assert.deepEqual(jobs('jobs'), names, 'named after the version and the run, for the window')
  assert.deepEqual(v.runs.map((r) => r.job).sort(), names)
  await versionBench({ ...o, label: 'v2', runs: 1, regress: fakeRegress([]) })
  assert.equal(jobs('jobs').length, 9, 'two versions side by side in one folder')
  await assert.rejects(versionBench({ ...o, commit: 'def', regress: fakeRegress([]) }), /v1.*abc.*another --label/s)
  await assert.rejects(versionBench({ ...o, config: { ...config, agent: { ...config.agent, effort: 'low' } }, regress: fakeRegress([]) }), /agent\.effort.*another --label/s)
  await assert.rejects(versionBench({ ...o, label: '../x', regress: fakeRegress([]) }), /--label/)
  await assert.rejects(versionBench({ ...o, label: 'v3', runs: 0, regress: fakeRegress([]) }), /--runs/)
})
