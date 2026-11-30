// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, quantileAbs } from '../src/core/criteria.ts'
import { parsePlan, planFromGraph } from '../src/core/plan.ts'
import { checkConfig, loadConfig, profileOf } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'
import { fitsBetter } from '../src/correct.ts'
import { reportData, reportMarkdown } from '../src/report.ts'
import type { JournalEvent } from '../src/journal.ts'

const c = { tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }

test('exit criteria: each one checked, a missing reading fails', () => {
  assert.deepEqual(evaluate({ bodies: 1, withinPct: 95, p99: 0.2, volumeErrorPct: 1 }, c), { met: true, failed: [] })
  const r = evaluate({ bodies: 1, withinPct: 85, p99: 0.5, volumeErrorPct: 1 }, c)
  assert.deepEqual(r.failed.map((f) => f.criterion), ['within', 'deviation'])
  assert.deepEqual(evaluate({ bodies: 1, withinPct: 95, volumeErrorPct: 1 }, c).failed, [{ criterion: 'deviation', value: null, limit: 0.3 }])
  assert.equal(evaluate({ bodies: 0 }, c).failed[0].criterion, 'bodies')
})

test('a deep place fails the exit even when the shares pass: a hole not cut', () => {
  const ok = { bodies: 1, withinPct: 95, p99: 0.2, volumeErrorPct: 1 }
  assert.deepEqual(evaluate({ ...ok, worstPlace: 2.5 }, c).failed, [{ criterion: 'place', value: 2.5, limit: 0.3 }])
  assert.equal(evaluate({ ...ok, worstPlace: 0.2 }, c).met, true)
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

test('a correction is kept only when the model clearly fits better', () => {
  assert.ok(fitsBetter({ withinPct: 60, volumeErrorPct: 3 }, { withinPct: 95, volumeErrorPct: 1 }))
  assert.ok(!fitsBetter({ withinPct: 60, volumeErrorPct: 1 }, { withinPct: 60.2, volumeErrorPct: 1 }), 'noise is not better')
  assert.ok(!fitsBetter({ withinPct: 60, volumeErrorPct: 1 }, { withinPct: 80, volumeErrorPct: 4 }), 'more material wrong')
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
  assert.throws(() => checkConfig({ ...cfg, auth: { ...cfg.auth, mode: 'oauth' as never } }), /auth.mode/)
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
