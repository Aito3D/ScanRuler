// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { betterModel, evaluate, leaveOut, onlyExplainedLeft, outsideBoxes, passGained, quantileAbs, trackStall } from '../src/core/criteria.ts'
import { parsePlan, planFromGraph } from '../src/core/plan.ts'
import { checkConfig, loadConfig, profileOf } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'
import { reportData, reportMarkdown } from '../src/report.ts'
import type { JournalEvent } from '../src/journal.ts'
import { cachedReadings } from '../src/run.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const c = { tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }

test('exit criteria: each one checked, a missing reading fails', () => {
  assert.deepEqual(evaluate({ bodies: 1, withinPct: 95, p99: 0.2, volumeErrorPct: 1 }, c), { met: true, failed: [] })
  const r = evaluate({ bodies: 1, withinPct: 85, p99: 0.5, volumeErrorPct: 1 }, c)
  assert.deepEqual(r.failed.map((f) => f.criterion), ['within', 'deviation'])
  assert.deepEqual(evaluate({ bodies: 1, withinPct: 95, volumeErrorPct: 1 }, c).failed, [{ criterion: 'deviation', value: null, limit: 0.3 }])
  assert.equal(evaluate({ bodies: 0 }, c).failed[0].criterion, 'bodies')
})

test('a pass is worth another only if it moved a measure: a point within, or a tenth off a deviation', () => {
  // From real jobs: 1_3118 73.8 → 73.8, 3121 83.8 → 84.2 (stop); car_vent 79.4 → 85.5 (go on).
  assert.equal(passGained({ withinPct: 73.8, p99: 1.1 }, { withinPct: 73.8, p99: 1.1 }), false)
  assert.equal(passGained({ withinPct: 83.8, p99: 0.6 }, { withinPct: 84.2, p99: 0.55 }), false)
  assert.equal(passGained({ withinPct: 79.4, p99: 0.5 }, { withinPct: 85.5, p99: 0.5 }), true)
  assert.equal(passGained({ withinPct: 50, p99: 4.7 }, { withinPct: 50, p99: 3.7 }), true, 'the deviation a tenth lower')
  assert.equal(passGained({ withinPct: 90, worstPlace: 3 }, { withinPct: 90, worstPlace: 1.2 }), true, 'the worst place shallower')
  assert.equal(passGained({ withinPct: 90, volumeErrorPct: 6 }, { withinPct: 90, volumeErrorPct: 3 }), true)
  assert.equal(passGained({ withinPct: 90 }, { withinPct: 90 }), false, 'an unread measure gains nothing')
  assert.equal(passGained({ bodies: 0 }, { withinPct: 40 }), true, 'a body where there was none')
})

test('checkpoints are counted from the last gain on the best model, not on the one before', () => {
  // lensocap's checkpoints, then 1_3118's creeping half points: against the previous one each would look like a gain.
  const s: Parameters<typeof trackStall>[0] = { since: 0 }
  assert.deepEqual([77.2, 89.9, 92.4, 92.4, 92.4, 92.4].map((w) => trackStall(s, { withinPct: w, worstPlace: 1.29 })), [0, 0, 0, 1, 2, 3])
  const t: Parameters<typeof trackStall>[0] = { since: 0 }
  assert.deepEqual([77.2, 77.6, 77.9, 78.3, 78.5].map((w) => trackStall(t, { withinPct: w })), [0, 1, 2, 0, 1], '+1.1 on the best is a gain')
})

test('of two models, the one that meets the criteria, else the larger share within', () => {
  assert.equal(betterModel({ met: false, metrics: { withinPct: 80 } }, { met: false, metrics: { withinPct: 75 } }), true)
  assert.equal(betterModel({ met: false, metrics: { withinPct: 75 } }, { met: false, metrics: { withinPct: 75 } }), false, 'a tie keeps the first')
  assert.equal(betterModel({ met: true, metrics: { withinPct: 70 } }, { met: false, metrics: { withinPct: 90 } }), true)
  assert.equal(betterModel({ met: false, metrics: { bodies: 0 } }, { met: false, metrics: { withinPct: 10 } }), false, 'no body never wins')
})

test('a deep place fails the exit even when the shares pass: a hole not cut', () => {
  const ok = { bodies: 1, withinPct: 95, p99: 0.2, volumeErrorPct: 1 }
  assert.deepEqual(evaluate({ ...ok, worstPlace: 2.5 }, c).failed, [{ criterion: 'place', value: 2.5, limit: 0.3 }])
  assert.equal(evaluate({ ...ok, worstPlace: 0.2 }, c).met, true)
})

test('the exported STEP is judged once read back: valid, and exactly one solid', () => {
  const ok = { bodies: 1, withinPct: 95, p99: 0.2, volumeErrorPct: 1 }
  assert.equal(evaluate({ ...ok, stepOk: true, stepParts: 1 }, c).met, true)
  assert.deepEqual(evaluate({ ...ok, stepOk: false, stepParts: 2 }, c).failed, [
    { criterion: 'step', value: 0, limit: 1 },
    { criterion: 'parts', value: 2, limit: 1 },
  ])
  assert.equal(evaluate(ok, c).met, true, 'before the export (checkpoints, the first final check) nothing is read off a STEP')
})

test('a job the person accepted is done, and the report says its criteria were not met', () => {
  let seq = 0
  const ev = (type: string, data: unknown) => ({ seq: ++seq, ts: '2026-11-29T10:00:00.000Z', type, data }) as JournalEvent
  const events = [
    ev('job.created', { jobId: 'j1', scan: '/x/plate.stl', units: 'mm' }),
    ev('job.started', { mode: 'fresh', attempt: 1 }),
    ev('validation.result', { metrics: { bodies: 1, withinPct: 32.7, volumeErrorPct: 26.5, stepOk: true, stepParts: 2 }, met: false, failed: [{ criterion: 'parts', value: 2, limit: 1 }], profile: 'usine', criteria: c, phase: 'final', iteration: 0 }),
    ev('job.finished', { status: 'done', step: '/o/plate.step', project: '/o/plate.scanruler', durationMs: 1, criteriaMet: false }),
    ev('job.approved', {}),
  ]
  const d = reportData(events, loadConfig(NO_LOCAL))
  assert.deepEqual([d.status, d.criteriaMet], ['done', false])
  const md = reportMarkdown(d, events)
  assert.match(md, /\*\*Acceptée, critères non atteints\*\*/)
  assert.match(md, /\| STEP relu valide \| ✓ \| ✓ \| ✓ \|/)
  assert.match(md, /\| Solides dans le STEP \| 1 \| 2 \| ✗ \|/)
  const met = [...events.slice(0, 3), ev('job.finished', { status: 'done', step: '/o/plate.step', project: '/o/plate.scanruler', durationMs: 1, criteriaMet: true })]
  assert.match(reportMarkdown(reportData(met, loadConfig(NO_LOCAL)), met), /\*\*Terminée\*\*/)
})

test('the 99th percentile shrugs off a few stray points, but counts points beyond reach as far', () => {
  const d = new Float32Array(1000).fill(0.01)
  d[0] = 5
  d[1] = NaN
  assert.equal(quantileAbs(d, 0.99), 0.009999999776482582)
  // 2 % of the scan with no model within reach (an unmodelled boss): the p99 lies among them.
  d.fill(NaN, 0, 20)
  assert.equal(quantileAbs(d, 0.99), Infinity)
  assert.equal(evaluate({ bodies: 1, withinPct: 95, p99: Infinity, volumeErrorPct: 1 }, c).met, false)
  assert.equal(quantileAbs(new Float32Array([NaN]), 0.99), Infinity)
  assert.equal(quantileAbs(new Float32Array([]), 0.99), undefined)
})

test('plans: the JSON in an answer is read and checked, anything else refused', () => {
  const p = parsePlan('Here:\n```json\n{"archetype":"prismatic","groups":[{"name":"Base","features":[{"kind":"extrude","purpose":"plate","values":{"depth":8,"bad":{"x":1}}}]}],"assumptions":["8 mm"]}\n```')
  assert.equal(p.groups[0].features[0].kind, 'extrude')
  assert.deepEqual(p.groups[0].features[0].values, { depth: 8 })
  assert.throws(() => parsePlan('no plan'))
  assert.throws(() => parsePlan('{"groups": []}'))
  const g = { size: { min: [0, 0, 0], max: [1, 1, 1] }, noise: 0, planes: [], cylinders: [{ id: 'C1', kind: 'hole' as const, radius: 5, axis: [0, 0, 1], point: [0, 0, 0], from: 0, to: 8, sigma: 0.01, area: 1 }], axes: [], extrusions: [{ dir: [0, 0, 1], depth: 8, planes: ['P1', 'P2'] }], symmetries: [], patterns: [], notes: [] }
  assert.deepEqual(planFromGraph(g).groups.map((x) => x.name), ['Base body', 'Holes'])
})

test('config: the shipped one loads; mistakes are refused with where they are', () => {
  const cfg = loadConfig(NO_LOCAL)
  assert.ok(cfg.profiles[cfg.defaultProfile])
  assert.equal(profileOf(cfg, 'nope').name, cfg.defaultProfile)
  assert.throws(() => checkConfig({ ...cfg, defaultProfile: 'nope' }), /defaultProfile/)
  assert.throws(() => checkConfig({ ...cfg, profiles: { x: { ...cfg.profiles[cfg.defaultProfile], minWithinPct: 120 } } }), /percentage/)
  assert.throws(() => checkConfig({ ...cfg, profiles: { x: { ...cfg.profiles[cfg.defaultProfile], edgeBreak: -1 } } }), /edgeBreak/)
  assert.throws(() => checkConfig({ ...cfg, auth: { ...cfg.auth, mode: 'oauth' as never } }), /auth.mode/)
  assert.throws(() => checkConfig({ ...cfg, agent: { ...cfg.agent, sheet: 'false' as never } }), /agent.sheet is true or false/)
  assert.equal(checkConfig({ ...cfg, agent: { ...cfg.agent, sheet: undefined } }).agent.sheet, false, 'no sheet unless asked for')
  assert.throws(() => checkConfig({ ...cfg, pricing: { currency: 'USD', models: { m: { input: -1, output: 1, cacheRead: 0, cacheWrite: 0 } } } }), /pricing.models.m.input/)
  assert.throws(() => checkConfig({ ...cfg, pricing: { currency: 'dollars', models: {} } }), /pricing.currency/)
})

test('the report says what was measured, inferred and rounded, and what failed', () => {
  let seq = 0
  const ev = (type: string, data: unknown) => ({ seq: ++seq, ts: '2026-11-29T10:00:00.000Z', type, data }) as JournalEvent
  const events = [
    ev('job.created', { jobId: 'j1', scan: '/x/plate.stl', units: 'mm' }),
    ev('job.started', { mode: 'fresh', attempt: 1 }),
    ev('snapshot.created', { n: 1, afterTool: 't', dir: '/d', model: null, project: null, features: [{ name: 'Plate', kind: 'extrude' }, { name: 'Fillet 1', kind: 'fillet' }], metrics: null, scanPose: null }),
    ev('question.opened', { questionId: 'q1', question: 'Hole through?', assumption: 'Through.' }),
    ev('agent.finished', { summary: 's', features: [{ name: 'Plate', support: 'measured', basis: 'faces P1 P2' }], roundings: [{ what: 'thickness', measured: 8.02, nominal: 8, why: 'scan noise' }] }),
    ev('validation.result', { metrics: { bodies: 1, withinPct: 85.4, p99: 0.12, volumeErrorPct: 0.5, tolerance: 0.1 }, met: false, failed: [{ criterion: 'within', value: 85.4, limit: 90 }], profile: 'usine', criteria: c, phase: 'final', iteration: 0 }),
    ev('usage.recorded', { usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, model: 'm', turn: 1 }),
    ev('job.finished', { status: 'needs_review', step: '/o/plate.step', project: '/o/plate.scanruler', durationMs: 60000, reason: 'criteria not met: within' }),
  ]
  const md = reportMarkdown(reportData(events, loadConfig(NO_LOCAL)), events)
  assert.match(md, /À vérifier/)
  assert.match(md, /\| Part du scan dans ±0.1 mm \| ≥ 90 % \| 85.4 % \| ✗ \|/)
  assert.match(md, /\| Écart au 99e centile \| ≤ 0.3 mm \| 0.120 mm \| ✓ \|/)
  assert.match(md, /\| Plate \| extrude \| mesuré \| faces P1 P2 \|/)
  assert.match(md, /\| Fillet 1 \| fillet \| non indiqué par l’agent/)
  assert.match(md, /1 fonction\(s\) sans étayage/)
  assert.match(md, /\| thickness \| 8.02 \| 8 \| scan noise \|/)
  assert.match(md, /Hole through\? — \*hypothèse retenue :\* Through\./)
})

test('the scan readings are read once per scan content and app build, then taken from the cache', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-analyze-'))
  const scan = join(root, 'part.stl')
  writeFileSync(scan, 'solid a')
  let reads = 0
  const read = async () => ({ bounds: { min: [0, 0, 0], max: [1, 1, 1] }, noise: ++reads, notes: [], regions: [], curvedRuns: [] })
  assert.deepEqual([(await cachedReadings(root, scan, '0.12.0-abc', read)).cached, reads], [false, 1])
  const again = await cachedReadings(root, scan, '0.12.0-abc', read)
  assert.deepEqual([again.cached, again.readings.noise, reads], [true, 1, 1], 'the same scan, the same build: no upstream call')
  assert.equal((await cachedReadings(root, scan, '0.12.0-def', read)).cached, false, 'a rebuilt app reads again')
  writeFileSync(scan, 'solid b')
  assert.equal((await cachedReadings(root, scan, '0.12.0-abc', read)).cached, false, 'another scan under the same name reads again')
  assert.equal((await cachedReadings(root, scan, null, read)).cached, false, 'no build id: nothing cached')
  assert.equal(reads, 4)
})

test('a pass gains only on a criterion that failed, when told which', () => {
  const before = { withinPct: 94.5, worstPlace: 1.28, volumeErrorPct: 9.9 }
  const after = { withinPct: 94.5, worstPlace: 1.15, volumeErrorPct: 9.7 }
  assert.equal(passGained(before, after), true, 'untold: the worst place a tenth shallower')
  assert.equal(passGained(before, after, ['volume']), false, 'the volume that failed stood still')
  assert.equal(passGained(before, after, ['volume', 'place']), true)
  assert.equal(passGained({ withinPct: 77 }, { withinPct: 78.2 }, ['within']), true)
})

test('corrections have nothing to model once every place over the limit is explained', () => {
  const leg = { kind: 'off', mm3: 20, maxDepth: 1.17, at: [3, 0, -25] }
  const hole = { kind: 'excess', mm3: 30, maxDepth: 2, at: [0, 5, 0] }
  const shallow = { kind: 'off', mm3: 50, maxDepth: 0.4, at: [9, 9, 9] }
  assert.equal(onlyExplainedLeft([leg, shallow], [{ at: [3, 0, -25] }], 1), true)
  assert.equal(onlyExplainedLeft([leg, hole], [{ at: [3, 0, -25] }], 1), false, 'a hole not cut is still to model')
  assert.equal(onlyExplainedLeft([leg], undefined, 1), false)
  assert.equal(onlyExplainedLeft([shallow], [], 1), false, 'no place over the limit: other criteria decide')
})

test('vertices inside an excused place are left out of the share within and the deviations', () => {
  // Four vertices along X, the scan frame 10 mm under the part frame in Z; the box holds the last two.
  const scan = new Float32Array([0, 0, -10, 1, 0, -10, 2, 0, -10, 3, 0, -10])
  const pose = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 10] }
  const keep = outsideBoxes(scan, pose, [{ min: [1.5, -1, -1], max: [3.5, 1, 1] }])
  assert.deepEqual([...keep], [1, 1, 0, 0])
  assert.deepEqual([...outsideBoxes(scan, null, [{ min: [1.5, -1, -1], max: [3.5, 1, 1] }])], [1, 1, 1, 1], 'unposed, the scan lies under the box')
  const d = new Float32Array([0.05, -0.25, 1.5, 0.1])
  const read = leaveOut(d, keep, 0.2, 50)
  assert.deepEqual([...read.d].map((v) => +v.toFixed(2)), [0.05, -0.25])
  assert.equal(read.withinPct, 50, '2 of 4 within, less the one within inside the box: 1 of 2')
  assert.equal(leaveOut(d, new Uint8Array([1, 1, 1, 1]), 0.2, 50).d, d, 'nothing excused: as read')
  assert.equal(leaveOut(d, new Uint8Array(4), 0.2, 50).d, d, 'everything excused: nothing would be measured, so as read')
})
