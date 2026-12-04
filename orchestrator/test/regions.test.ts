// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ScanReadings } from '../src/core/feature-graph.ts'
import { chooseKind, fitBand, type Fit } from '../src/core/regions.ts'
import { readingsFrom, TYPED_RUNS_MAX, typeRuns, type Upstream } from '../src/upstream-adapter/index.ts'

const f = (kind: Fit['kind'], sigma: number, radius = 10): Fit => ({ kind, sigma, radius })

test('the simplest fit within a tenth of the lowest is kept', () => {
  assert.equal(chooseKind([f('torus', 0.03), f('cone', 0.032), f('sphere', 0.2)], 0.05, 100)?.kind, 'cone')
  assert.equal(chooseKind([f('torus', 0.03), f('sphere', 0.033)], 0.05, 100)?.kind, 'sphere')
  assert.equal(chooseKind([f('torus', 0.03), f('cone', 0.034)], 0.05, 100)?.kind, 'torus')
})

test('no fit within the band, or none at all: freeform', () => {
  assert.equal(chooseKind([f('sphere', 0.06), f('cone', 0.2)], 0.05, 100), null)
  assert.equal(chooseKind([], 0.05, 100), null)
})

test('a radius past the part is no fit: a shallow patch is not a huge sphere', () => {
  assert.equal(chooseKind([f('sphere', 0.01, 400)], 0.05, 100), null)
  assert.equal(chooseKind([f('sphere', 0.01, 400), f('torus', 0.04, 30)], 0.05, 100)?.kind, 'torus')
})

test('the band without a noise reading is the floor', () => {
  assert.equal(fitBand(null), 0.05)
  assert.equal(+fitBand(0.04).toFixed(6), 0.12)
  assert.equal(chooseKind([f('sphere', NaN)], fitBand(null), 100), null)
})

// ---- Typing the runs through upstream ---------------------------------------

type Call = { tool: string; args?: Record<string, unknown> }
/** An upstream that answers what the test says and keeps the calls it got. */
function fakeUpstream(answer: (c: Call) => unknown) {
  const calls: Call[] = []
  const up = {
    call: async (tool: string, args?: Record<string, unknown>) => {
      calls.push({ tool, args })
      return answer({ tool, args })
    },
  } as unknown as Upstream
  return { up, calls }
}
const fitAnswer = (id: number, fit: Record<string, unknown>) => ({ element: { id, fit } })
const readings = (curvedRuns: ScanReadings['curvedRuns'], noise: number | null = 0.01): ScanReadings => ({ bounds: { min: [0, 0, 0], max: [60, 80, 0] }, noise, notes: [], regions: [], curvedRuns })
/** Cone σ 0.02, sphere σ 0.3, torus σ 0.021, as upstream words them. */
const threeFits = ({ tool, args }: Call): unknown => {
  if (tool === 'history_checkpoint') return { checkpoint: 'c1' }
  if (tool !== 'element_fit_marked') return {}
  if (args?.kind === 'cone') return fitAnswer(1, { kind: 'cone', center: [0, 0, 10], axis: [0, 0, 1], halfAngle: 45, radius: 4, sigma: 0.02 })
  if (args?.kind === 'sphere') return fitAnswer(2, { kind: 'sphere', center: [0, 0, 0], radius: 12, sigma: 0.3 })
  return fitAnswer(3, { kind: 'torus', center: [0, 0, 25], axis: [0, 0, 1], majorRadius: 6, minorRadius: 2, sigma: 0.021 })
}

test('a run upstream names a cylinder, or gives along for, is not fitted', async () => {
  const r = readings([
    { regions: [1, 2], area: 50, cylinder: { radius: 5, axis: [0, 0, 1], sigma: 0.01 } },
    { regions: [3, 4], area: 40, along: [0, 0, 1] },
  ])
  const { up, calls } = fakeUpstream(threeFits)
  await typeRuns(up, r)
  assert.deepEqual(calls, [])
  assert.deepEqual(r.curvedRuns.map((c) => c.fit), [undefined, undefined])
})

test('any other run takes the kind the rule picks, and the session is put back', async () => {
  const r = readings([{ regions: [5, 6], area: 30 }])
  const { up, calls } = fakeUpstream(threeFits)
  await typeRuns(up, r)
  assert.deepEqual(calls.map((c) => c.tool), ['history_checkpoint', 'scan_segment', 'element_fit_marked', 'element_fit_marked', 'element_fit_marked', 'history_restore'])
  assert.deepEqual(calls[1].args?.mark, [5, 6])
  assert.deepEqual(calls[5].args, { checkpoint: 'c1' })
  // The apex: back from the middle of the surface along the axis, by radius / tan(half-angle).
  const fit = r.curvedRuns[0].fit!
  assert.deepEqual({ ...fit, point: fit.point!.map((v) => +v.toFixed(6)) }, { kind: 'cone', sigma: 0.02, radius: 4, point: [0, 0, 6], axis: [0, 0, 1], halfAngleDeg: 45 })
})

test('a torus keeps its two radii and its centre', async () => {
  const torusOnly = (c: Call) => (c.tool === 'element_fit_marked' && c.args?.kind !== 'torus' ? Promise.reject(new Error('no fit')) : threeFits(c))
  const r = readings([{ regions: [7], area: 9 }])
  await typeRuns(fakeUpstream(torusOnly).up, r)
  assert.deepEqual(r.curvedRuns[0].fit, { kind: 'torus', sigma: 0.021, radius: 6, minor: 2, point: [0, 0, 25], axis: [0, 0, 1] })
})

test('a fit that throws is no fit; all throwing, or no such tool: the run stays untyped and typeRuns resolves', async () => {
  const r = readings([{ regions: [5, 6], area: 30 }])
  await typeRuns(fakeUpstream((c) => (c.tool === 'element_fit_marked' ? Promise.reject(new Error('refused')) : threeFits(c))).up, r)
  assert.equal(r.curvedRuns[0].fit, undefined)
  await typeRuns(fakeUpstream(() => Promise.reject(new Error('unknown tool'))).up, r)
  assert.equal(r.curvedRuns[0].fit, undefined)
})

test('a refused history_restore removes the elements made instead', async () => {
  const r = readings([{ regions: [5, 6], area: 30 }])
  const { up, calls } = fakeUpstream((c) => (c.tool === 'history_restore' ? Promise.reject(new Error('history dropped')) : threeFits(c)))
  await typeRuns(up, r)
  assert.deepEqual(calls.filter((c) => c.tool === 'element_remove').map((c) => c.args), [{ element: 1 }, { element: 2 }, { element: 3 }])
  assert.equal(r.curvedRuns[0].fit?.kind, 'cone')
})

test('only the 30 largest runs are fitted', async () => {
  assert.equal(TYPED_RUNS_MAX, 30)
  const r = readings(Array.from({ length: 35 }, (_, i) => ({ regions: [i + 1], area: i + 1 })))
  const { up, calls } = fakeUpstream(threeFits)
  await typeRuns(up, r)
  assert.equal(calls.filter((c) => c.tool === 'history_checkpoint').length, 30)
  assert.deepEqual(r.curvedRuns.map((c) => Boolean(c.fit)), Array.from({ length: 35 }, (_, i) => i >= 5), 'the five smallest are left')
})

test('readingsFrom keeps along', () => {
  const scan = { bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as Parameters<typeof readingsFrom>[0]
  assert.deepEqual(readingsFrom(scan, null, { regions: [], curvedRuns: [{ regions: [1], area: 2, along: [0, 0, 1] }] }).curvedRuns[0].along, [0, 0, 1])
})
