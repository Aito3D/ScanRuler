// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { writeRegions } from '../src/run.ts'
import { buildFeatureGraph, type ScanReadings } from '../src/core/feature-graph.ts'
import { chooseKind, fitBand, regionsOf, type Fit } from '../src/core/regions.ts'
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

/** Three runs, the first two joined by a smooth edge between their strips 1 and 2: one surface upstream cut in two. */
const slivers = (): ScanReadings => ({
  ...readings([{ regions: [1], area: 10 }, { regions: [2], area: 9 }, { regions: [3], area: 8 }]),
  regions: [1, 2, 3].map((id) => ({ id, normal: [0, 0, 1], point: [id, 0, 0], sigma: 0.04, area: 5, box: { min: [0, 0, 0], max: [1, 1, 1] }, curved: true, ...(id < 3 ? { smooth: [3 - id] } : {}) })),
})

test('runs joined by smooth edges are fitted together first: a sliver of a cone alone fits no cone', async () => {
  const r = slivers()
  // Upstream fits a cone on the two slivers together, and nothing on one alone.
  let marked: unknown = null
  const { up, calls } = fakeUpstream((c) => {
    if (c.tool === 'scan_segment') marked = c.args?.mark
    return c.tool === 'element_fit_marked' && (marked as number[]).length < 2 ? Promise.reject(new Error('no fit')) : threeFits(c)
  })
  await typeRuns(up, r)
  assert.deepEqual(calls.filter((c) => c.tool === 'scan_segment').map((c) => c.args?.mark), [[1, 2], [3]], 'the pair once, then the run left alone')
  assert.deepEqual(r.curvedRuns.map((c) => c.fit?.kind), ['cone', 'cone', undefined])
})

test('runs joined by smooth edges that no one kind fits are each tried alone', async () => {
  const r = slivers()
  let marked: unknown = null
  const { up, calls } = fakeUpstream((c) => {
    if (c.tool === 'scan_segment') marked = c.args?.mark
    return c.tool === 'element_fit_marked' && (marked as number[]).length > 1 ? Promise.reject(new Error('no fit')) : threeFits(c)
  })
  await typeRuns(up, r)
  assert.deepEqual(calls.filter((c) => c.tool === 'scan_segment').map((c) => c.args?.mark), [[1, 2], [1], [2], [3]])
  assert.deepEqual(r.curvedRuns.map((c) => c.fit?.kind), ['cone', 'cone', 'cone'])
})

test('readingsFrom keeps which regions a region joins smoothly', () => {
  const scan = { bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as Parameters<typeof readingsFrom>[0]
  const g = { id: 1, normal: [0, 0, 1], point: [0, 0, 0], sigma: 0.01, area: 1, box: box(0), neighbours: [{ id: 2, deg: 20, smooth: true }, { id: 3, deg: 90, smooth: false }] }
  assert.deepEqual(readingsFrom(scan, null, { regions: [g, { ...g, id: 4, neighbours: [] }] }).regions.map((x) => x.smooth), [[2], undefined])
})

// ---- The regions of a job, and the graph ------------------------------------

const box = (x: number) => ({ min: [x, 0, 0], max: [x + 1, 1, 1] })
const flat = (id: number, curved = false) => ({ id, normal: [0, 0, 1], point: [id, 0, 0], sigma: 0.01, area: 10, box: box(id), curved })
const cone: Fit = { kind: 'cone', sigma: 0.02, radius: 4, point: [0, 0, 6], axis: [0, 0, 1], halfAngleDeg: 45 }
const torus = (z: number): Fit => ({ kind: 'torus', sigma: 0.01, radius: 6, minor: 2, point: [0, 0, z], axis: [0, 0, 1] })
/** A flat face, a hole upstream names (strips 2, 3 round the z axis at [10, 10]), a cone, an extruded profile, a run nothing fits. */
const part = (): ScanReadings => ({
  bounds: { min: [0, 0, 0], max: [60, 80, 0] },
  noise: 0.01,
  notes: [],
  regions: [
    flat(1),
    { id: 2, normal: [-1, 0, 0], point: [15, 10, 0], sigma: 0.04, area: 5, box: { min: [14, 8, 0], max: [15, 12, 8] }, curved: true },
    { id: 3, normal: [1, 0, 0], point: [5, 10, 0], sigma: 0.04, area: 5, box: { min: [5, 8, 0], max: [6, 12, 8] }, curved: true },
    ...[4, 5, 6, 7, 8].map((id) => flat(id, true)),
    flat(9, true),
  ],
  curvedRuns: [
    { regions: [2, 3], area: 50, cylinder: { radius: 5, axis: [0, 0, 1], sigma: 0.01 } },
    { regions: [4, 5], area: 40, fit: cone },
    { regions: [6, 7], area: 30, along: [0, 0, 1] },
    { regions: [8], area: 20 },
  ],
})

test('regions: each flat face a plane, each run one region of its type; a stray strip is none', () => {
  const r = part()
  const regions = regionsOf(r, buildFeatureGraph(r))
  assert.deepEqual(regions.map((g) => [g.id, g.type, g.from]), [[1, 'plane', [1]], [2, 'cylinder', [2, 3]], [3, 'cone', [4, 5]], [4, 'freeform', [6, 7]], [5, 'freeform', [8]]])
  assert.deepEqual([regions[0].point, regions[0].axis], [[1, 0, 0], [0, 0, 1]])
  const hole = regions[1]
  assert.deepEqual([hole.radius, hole.axis, hole.point!.map((v) => +v.toFixed(3))], [5, [0, 0, 1], [10, 10, 0]], 'the axis as the graph places it')
  assert.deepEqual([regions[2].point, regions[2].axis, regions[2].halfAngleDeg, regions[2].sigma], [[0, 0, 6], [0, 0, 1], 45, 0.02])
  assert.deepEqual(regions[2].box, { min: [4, 0, 0], max: [6, 1, 1] }, 'the box round its strips')
  assert.deepEqual([regions[3].along, regions[4].along], [[0, 0, 1], undefined])
})

test('one surface cut into several runs is one region when their fits agree', () => {
  const r = part()
  r.curvedRuns = [{ regions: [4], area: 7, fit: torus(25) }, { regions: [5, 6], area: 9, fit: torus(25.01) }, { regions: [7], area: 3, fit: torus(40) }]
  const tori = regionsOf(r, buildFeatureGraph(r)).filter((g) => g.type === 'torus')
  assert.deepEqual(tori.map((g) => [g.from, g.area]), [[[4, 5, 6], 16], [[7], 3]])
  assert.deepEqual(buildFeatureGraph(r).tori?.map((t) => [t.id, t.area]), [['T1', 16], ['T2', 3]])
})

test('the graph names cones and freeforms and leaves planes and cylinders as they were', () => {
  const g = buildFeatureGraph(part())
  assert.deepEqual(g.cones, [{ id: 'K1', apex: [0, 0, 6], axis: [0, 0, 1], halfAngleDeg: 45, sigma: 0.02, area: 40 }])
  assert.deepEqual(g.freeforms?.map((f) => [f.id, f.area, f.along]), [['F1', 30, [0, 0, 1]], ['F2', 20, undefined]])
  assert.equal(g.spheres, undefined)
  const bare = part()
  for (const c of bare.curvedRuns) {
    delete c.fit
    delete c.along
  }
  const before = buildFeatureGraph(bare)
  assert.deepEqual([g.planes, g.cylinders, g.axes, g.symmetries], [before.planes, before.cylinders, before.axes, before.symmetries])
})

test('readings without a curved run that is not a cylinder give a graph without the new fields', () => {
  const r = part()
  r.curvedRuns = r.curvedRuns.slice(0, 1)
  const g = buildFeatureGraph(r)
  assert.deepEqual([g.cones, g.spheres, g.tori, g.freeforms], [undefined, undefined, undefined, undefined])
})

test('Analyze leaves the regions in the job folder, and a folder it cannot write to stops nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-regions-'))
  const r = part()
  assert.equal(writeRegions(dir, r, buildFeatureGraph(r)), 5)
  const read = JSON.parse(readFileSync(join(dir, 'regions.json'), 'utf8'))
  assert.deepEqual(read.map((g: { type: string }) => g.type), ['plane', 'cylinder', 'cone', 'freeform', 'freeform'])
  assert.deepEqual(readdirSync(dir), ['regions.json'], 'no half-written file left beside it')
  assert.equal(writeRegions(join(dir, 'regions.json', 'not-a-folder'), r, buildFeatureGraph(r)), null)
  assert.equal(writeRegions(dir, { ...r, regions: [], curvedRuns: [] }, buildFeatureGraph(r)), null, 'no region: no file to offer')
})

test('readingsFrom keeps along', () => {
  const scan = { bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as Parameters<typeof readingsFrom>[0]
  assert.deepEqual(readingsFrom(scan, null, { regions: [], curvedRuns: [{ regions: [1], area: 2, along: [0, 0, 1] }] }).curvedRuns[0].along, [0, 0, 1])
})
