// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cachedReadings, writeRegions } from '../src/run.ts'
import { buildFeatureGraph, type ScanReadings } from '../src/core/feature-graph.ts'
import { chooseKind, fitBand, leaningStrips, membership, regionsOf, type Fit } from '../src/core/regions.ts'
import type { ScanRegion } from '../../shared/src/journal.ts'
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

test('a run upstream names a cylinder is not fitted', async () => {
  const r = readings([{ regions: [1, 2], area: 50, cylinder: { radius: 5, axis: [0, 0, 1], sigma: 0.01 } }])
  const { up, calls } = fakeUpstream(threeFits)
  await typeRuns(up, r)
  assert.deepEqual(calls, [])
  assert.equal(r.curvedRuns[0].fit, undefined)
})

/** Upstream's cylinder on the marked points, leaving sigma. */
const cylinderOf = (sigma: number, radius = 9) => (c: Call): unknown =>
  c.tool === 'element_fit_marked' ? fitAnswer(7, { kind: 'cylinder', center: [0, 0, 5], axis: [0, 0, 1], radius, sigma }) : threeFits(c)

test('an extruded run is tried as a cylinder only: a cast bore upstream found not round enough is a cylinder', async () => {
  // Noise 0.01: the band is 0.05, and a cylinder may leave twice that.
  const r = readings([{ regions: [3, 4], area: 40, along: [0, 0, 1] }])
  const { up, calls } = fakeUpstream(cylinderOf(0.053))
  await typeRuns(up, r)
  assert.deepEqual(calls.map((c) => [c.tool, c.args?.kind]).filter(([t]) => t === 'element_fit_marked'), [['element_fit_marked', 'cylinder']])
  assert.equal(calls.at(-1)?.tool, 'history_restore')
  assert.deepEqual(r.curvedRuns[0].cylinder, { radius: 9, axis: [0, 0, 1], sigma: 0.053 })
  assert.equal(r.curvedRuns[0].fit, undefined)
})

test('an extruded run no cylinder holds on stays an extruded profile', async () => {
  for (const answer of [cylinderOf(0.18), cylinderOf(0.01, 500), cylinderOf(NaN)]) {
    const r = readings([{ regions: [3, 4], area: 40, along: [0, 0, 1] }])
    await typeRuns(fakeUpstream(answer).up, r)
    assert.equal(r.curvedRuns[0].cylinder, undefined)
    assert.deepEqual(r.curvedRuns[0].along, [0, 0, 1])
  }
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

test('a tab that does not answer ends the typing at once, and what was read is not kept for later jobs', async () => {
  const r = readings([{ regions: [1], area: 3 }, { regions: [2], area: 2 }, { regions: [3], area: 1 }])
  const { up, calls } = fakeUpstream(() => Promise.reject(new Error('the page did not answer')))
  await typeRuns(up, r)
  assert.equal(calls.length, 1, 'not one ten-minute wait a run')
  assert.equal(r.untyped, true)
  // Out of time: the round under way is finished, no other is started.
  const slow = readings([{ regions: [1], area: 3 }, { regions: [2], area: 2 }])
  const timed = fakeUpstream(threeFits)
  await typeRuns(timed.up, slow, 0)
  assert.equal(timed.calls.filter((c) => c.tool === 'history_checkpoint').length, 1)
  assert.equal(slow.untyped, true)
  const whole = readings([{ regions: [1], area: 3 }])
  await typeRuns(fakeUpstream(threeFits).up, whole)
  assert.equal(whole.untyped, undefined)
  // The cache keeps only readings typed to the end.
  const root = mkdtempSync(join(tmpdir(), 'eitri-untyped-'))
  const scan = join(root, 's.stl')
  writeFileSync(scan, 'solid')
  let reads = 0
  const read = async () => (++reads, { ...readings([]), ...(reads === 1 ? { untyped: true as const } : {}) })
  assert.equal((await cachedReadings(root, scan, 'b1', read)).cached, false)
  assert.equal((await cachedReadings(root, scan, 'b1', read)).cached, false, 'read again: the first was cut short')
  assert.equal((await cachedReadings(root, scan, 'b1', read)).cached, true)
  assert.equal(reads, 2)
})

test('an answer short of a field its kind needs is no fit, and the session is still put back', async () => {
  const broken = (fit: Record<string, unknown>) => async () => {
    const r = readings([{ regions: [1], area: 3 }])
    const { up, calls } = fakeUpstream((c) => (c.tool === 'element_fit_marked' ? (c.args?.kind === fit.kind ? fitAnswer(9, fit) : Promise.reject(new Error('no fit'))) : threeFits(c)))
    await typeRuns(up, r)
    return { fit: r.curvedRuns[0].fit, restored: calls.some((c) => c.tool === 'history_restore') }
  }
  assert.deepEqual(await broken({ kind: 'torus', center: [0, 0, 0], majorRadius: 6, minorRadius: 2, sigma: 0.01 })(), { fit: undefined, restored: true })
  assert.deepEqual(await broken({ kind: 'cone', center: [0, 0, 0], halfAngle: 30, radius: 4, sigma: 0.01 })(), { fit: undefined, restored: true })
  assert.deepEqual(await broken({ kind: 'cone', center: [0, 0, 0], axis: [0, 0, 1], halfAngle: 0, radius: 4, sigma: 0.01 })(), { fit: undefined, restored: true }, 'no apex: a cylinder')
  assert.deepEqual(await broken({ kind: 'sphere', center: [0, 0, 'x'], radius: 4, sigma: 0.01 })(), { fit: undefined, restored: true })
})

test('two grooves of one size are two surfaces: tori 3 mm apart on an axis, cone flanks 3.56 mm apart', () => {
  const r = part()
  const ring = (z: number): Fit => ({ kind: 'torus', sigma: 0.01, radius: 20, minor: 1, point: [0, 0, z], axis: [0, 0, 1] })
  // A 20° flank whose middle is at R30: its apex lies 30 / tan 20° back along the axis.
  const flank = (z: number): Fit => ({ kind: 'cone', sigma: 0.01, radius: 30, point: [0, 0, z - 30 / Math.tan((20 * Math.PI) / 180)], axis: [0, 0, 1], halfAngleDeg: 20 })
  const kinds = (fits: Fit[]) => {
    r.curvedRuns = fits.map((fit, i) => ({ regions: [4 + i], area: 5, fit }))
    return regionsOf(r, buildFeatureGraph(r)).filter((g) => g.type !== 'plane').map((g) => g.from)
  }
  assert.deepEqual(kinds([ring(0), ring(3)]), [[4], [5]])
  assert.deepEqual(kinds([ring(0), ring(0.02)]), [[4, 5]])
  assert.deepEqual(kinds([flank(0), flank(3.56)]), [[4], [5]])
  assert.deepEqual(kinds([flank(0), { ...flank(0), radius: 30 + 2 * Math.tan((20 * Math.PI) / 180) }]), [[4, 5]], 'another stretch of the same cone, 2 mm further up: the same apex, a larger middle')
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

// ---- Which region each vertex belongs to ------------------------------------

type P3 = [number, number, number]
/** A patch p(u, v) as an indexed mesh, u and v over 0…1; wound so its normal is du × dv, or the other way when flipped.
 *  24 steps: at a closed patch's seam the vertices are doubled, each with the normal of its own side only, and at 12
 *  steps round a circle that is the 15° a vertex may face off its surface. */
function patch(p: (u: number, v: number) => P3, n = 24, flipped = false): { positions: number[]; index: number[] } {
  const positions: number[] = []
  const index: number[] = []
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) positions.push(...p(i / n, j / n))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * (n + 1) + j, b = a + n + 1
      const quad = [a, b, a + 1, a + 1, b, b + 1]
      index.push(...(flipped ? quad.reverse() : quad))
    }
  }
  return { positions, index }
}
/** Patches as one mesh, and which patch each vertex came from. */
function meshOf(patches: { positions: number[]; index: number[] }[]) {
  const positions: number[] = []
  const index: number[] = []
  const of: number[] = []
  patches.forEach((m, k) => {
    const base = positions.length / 3
    positions.push(...m.positions)
    index.push(...m.index.map((i) => i + base))
    for (let i = 0; i < m.positions.length / 3; i++) of.push(k)
  })
  return { positions: new Float32Array(positions), index: new Uint32Array(index), of }
}
const region = (id: number, g: Partial<ScanRegion> & Pick<ScanRegion, 'type' | 'box'>): ScanRegion => ({ id, sigma: 0.01, area: 1, from: [id], ...g })
const flatAt = (z: number, x0 = 0, flipped = false) => patch((u, v) => [x0 + 10 * u, 10 * v, z], 24, flipped)
const planeRegion = region(1, { type: 'plane', point: [0, 0, 0], axis: [0, 0, 1], box: { min: [0, 0, -1], max: [10, 10, 1] } })
/** Each patch's vertices and the region the membership gave them: one value per patch when they all agree. */
const perPatch = (ids: Uint16Array, of: number[]) => [...new Set(of)].map((k) => [...new Set(of.flatMap((p, i) => (p === k ? [ids[i]] : [])))])

test('each vertex goes to the surface it lies on, and one a millimetre off every surface to none', () => {
  const rad = Math.PI / 180
  // A sphere's cap R10 about [30, 0, 0], and a band of a cone from the apex [60, 0, 0] up z, half-angle 30°.
  const cap = patch((u, v) => [30 + 10 * Math.sin(60 * rad * (0.1 + 0.9 * u)) * Math.cos(2 * Math.PI * v), 10 * Math.sin(60 * rad * (0.1 + 0.9 * u)) * Math.sin(2 * Math.PI * v), 10 * Math.cos(60 * rad * (0.1 + 0.9 * u))])
  const band = patch((u, v) => {
    const h = 5 + 10 * u
    return [60 + h * Math.tan(30 * rad) * Math.cos(2 * Math.PI * v), h * Math.tan(30 * rad) * Math.sin(2 * Math.PI * v), h]
  })
  // A tube's outer half: a torus about z through [90, 0, 0], ring R8, tube r2.
  const tube = patch((u, v) => [90 + (8 + 2 * Math.cos(Math.PI * (u - 0.5))) * Math.cos(2 * Math.PI * v), (8 + 2 * Math.cos(Math.PI * (u - 0.5))) * Math.sin(2 * Math.PI * v), 2 * Math.sin(Math.PI * (u - 0.5))])
  // A bore R3 along y through [5, 0, 20], seen from inside.
  const bore = patch((u, v) => [5 + 3 * Math.cos(2 * Math.PI * u), 10 * v, 20 + 3 * Math.sin(2 * Math.PI * u)], 24, true)
  const m = meshOf([flatAt(0), cap, band, tube, bore, flatAt(1)])
  const regions = [
    planeRegion,
    region(2, { type: 'sphere', point: [30, 0, 0], radius: 10, box: { min: [20, -10, 4], max: [40, 10, 11] } }),
    region(3, { type: 'cone', point: [60, 0, 0], axis: [0, 0, 1], halfAngleDeg: 30, box: { min: [50, -10, 4], max: [70, 10, 16] } }),
    region(4, { type: 'torus', point: [90, 0, 0], axis: [0, 0, 1], radius: 8, minor: 2, box: { min: [79, -11, -3], max: [101, 11, 3] } }),
    region(5, { type: 'cylinder', point: [5, 0, 20], axis: [0, 1, 0], radius: 3, box: { min: [1, -1, 16], max: [9, 11, 24] } }),
  ]
  assert.deepEqual(perPatch(membership(m.positions, m.index, regions, 0.05), m.of), [[1], [2], [3], [4], [5], [0]])
})

test('a vertex on a surface but outside its box, or facing the other way, is not taken', () => {
  const m = meshOf([flatAt(0), flatAt(0, 20), flatAt(0, 0, true)])
  assert.deepEqual(perPatch(membership(m.positions, m.index, [planeRegion], 0.05), m.of), [[1], [0], [0]])
})

test('a freeform, or a region with no surface placed, takes what is left in its box', () => {
  const wavy = patch((u, v) => [10 * u, 10 * v, 3 + Math.sin(6 * u)])
  const m = meshOf([flatAt(0), wavy, flatAt(8)])
  const free = region(2, { type: 'freeform', box: { min: [0, 0, -1], max: [10, 10, 5] } })
  assert.deepEqual(perPatch(membership(m.positions, m.index, [planeRegion, free], 0.05), m.of), [[1], [2], [0]])
  const unplaced = region(2, { type: 'cylinder', radius: 3, axis: [0, 1, 0], box: free.box })
  assert.deepEqual(perPatch(membership(m.positions, m.index, [planeRegion, unplaced], 0.05), m.of), [[1], [2], [0]])
})

test('readingsFrom keeps along', () => {
  const scan = { bounds: { min: [0, 0, 0], max: [1, 1, 1] } } as Parameters<typeof readingsFrom>[0]
  assert.deepEqual(readingsFrom(scan, null, { regions: [], curvedRuns: [{ regions: [1], area: 2, along: [0, 0, 1] }] }).curvedRuns[0].along, [0, 0, 1])
})

// ---- Strips the segmentation took for flat faces ---------------------------------

const rad = (deg: number) => (deg * Math.PI) / 180
/** A flat strip of a surface of revolution about z through (10, 10): at `turn` degrees round it, `rho` from the
 *  axis, its normal leaning `lean` degrees off square to the axis (0: a cylinder's strip). */
const strip = (id: number, turn: number, rho: number, lean = 0, smooth: number[] = [], z = 5) => {
  const [c, s] = [Math.cos(rad(turn)), Math.sin(rad(turn))]
  const point = [10 + rho * c, 10 + rho * s, z]
  return { id, normal: [-c * Math.cos(rad(lean)), -s * Math.cos(rad(lean)), Math.sin(rad(lean))], point, sigma: 0.04, area: 10, box: { min: point.map((v) => v - 1), max: point.map((v) => v + 1) }, curved: false, ...(smooth.length ? { smooth } : {}) }
}
/** A bore R5 about z through (10, 10), two of its strips in a run upstream named a cylinder. */
const bore = (extra: ScanReadings['regions']): ScanReadings => ({
  ...readings([{ regions: [1, 2], area: 50, cylinder: { radius: 5, axis: [0, 0, 1], sigma: 0.01 } }]),
  regions: [{ ...strip(1, 0, 4.9), curved: true }, { ...strip(2, 180, 4.9), curved: true }, ...extra],
})

test('a strip taken for a flat face that lies on a cylinder is part of the cylinder, not a plane', () => {
  // 3 and 4 on the bore; 5 square to the axis; 6 a wall facing the axis from 9 mm, on no cylinder.
  const r = bore([strip(3, 90, 4.9), strip(4, 270, 4.95), { ...strip(5, 0, 2), normal: [0, 0, 1] }, strip(6, 45, 9)])
  const regions = regionsOf(r, buildFeatureGraph(r))
  assert.deepEqual(regions.map((g) => [g.type, g.from]), [['plane', [5]], ['plane', [6]], ['cylinder', [1, 2, 3, 4]]])
  const hole = regions[2]
  assert.equal(hole.area, 70)
  assert.deepEqual([hole.box.min.map((v) => +v.toFixed(2)), hole.box.max.map((v) => +v.toFixed(2))], [[4.1, 4.05, 4], [15.9, 15.9, 6]], 'the box round all its strips')
})

test('flat strips leaning one way about a cylinder\u2019s axis and joined smoothly are offered as one run: a chamfer', () => {
  // A 60° chamfer at the bore's mouth in four facets round a third of a turn; 14 the flat face it runs into.
  const face = { ...strip(14, 0, 20, 0, [10]), normal: [0, 0, 1], area: 400 }
  const r = bore([strip(10, 0, 6, 60, [11, 14]), strip(11, 40, 6, 61, [10, 12]), strip(12, 80, 6, 59, [11, 13]), strip(13, 120, 6, 60, [12]), face])
  assert.deepEqual(leaningStrips(r), [{ regions: [10, 11, 12, 13], area: 40 }])
})

test('no run of leaning strips: two only, one flat face cut in pieces, strips not joined, or no cylinder to lean about', () => {
  const chamfer = [strip(10, 0, 6, 60, [11]), strip(11, 40, 6, 60, [10, 12]), strip(12, 80, 6, 60, [11])]
  assert.equal(leaningStrips(bore(chamfer)).length, 1)
  assert.deepEqual(leaningStrips(bore(chamfer.slice(0, 2))), [])
  assert.deepEqual(leaningStrips(bore([strip(10, 0, 6, 60, [11]), strip(11, 2, 6, 60, [10, 12]), strip(12, 4, 6, 60, [11])])), [], 'one sloping face')
  assert.deepEqual(leaningStrips(bore(chamfer.map(({ smooth: _s, ...g }) => g))), [])
  assert.deepEqual(leaningStrips({ ...bore(chamfer), curvedRuns: [] }), [])
  // The bore's own strips lean about the axis of a second, smaller cylinder askew to it: still no run.
  const askew = bore([strip(10, 0, 4.9, 0, [11]), strip(11, 40, 4.9, 0, [10, 12]), strip(12, 80, 4.9, 0, [11])])
  askew.curvedRuns.push({ regions: [2], area: 5, cylinder: { radius: 80, axis: [0.5, 0, 0.866], sigma: 0.01 } })
  assert.deepEqual(leaningStrips(askew), [])
  assert.deepEqual(leaningStrips(bore([strip(10, 0, 6, 30, [11]), strip(11, 40, 6, 60, [10, 12]), strip(12, 80, 6, 85, [11])])), [], 'three leans: no one cone')
})

test('a run of leaning strips upstream fits a cone on joins the readings; one it fits nothing on leaves them as they were', async () => {
  const chamfer = [strip(10, 0, 6, 60, [11]), strip(11, 40, 6, 60, [10, 12]), strip(12, 80, 6, 60, [11])]
  const r = bore(chamfer)
  const { up, calls } = fakeUpstream(threeFits)
  await typeRuns(up, r)
  assert.deepEqual(calls[1].args?.mark, [10, 11, 12])
  assert.deepEqual(calls.filter((c) => c.tool === 'element_fit_marked').map((c) => c.args?.kind), ['cone'], 'a cone or nothing')
  assert.deepEqual(r.curvedRuns.map((c) => [c.regions, c.fit?.kind]), [[[1, 2], undefined], [[10, 11, 12], 'cone']])
  const regions = regionsOf(r, buildFeatureGraph(r))
  assert.deepEqual(regions.map((g) => [g.type, g.from]), [['cylinder', [1, 2]], ['cone', [10, 11, 12]]])
  assert.deepEqual(buildFeatureGraph(r).planes, [], 'the cone\u2019s strips are no planes of the graph')
  const none = bore(chamfer)
  await typeRuns(fakeUpstream((c) => (c.tool === 'element_fit_marked' ? Promise.reject(new Error('no fit')) : threeFits(c))).up, none)
  assert.equal(none.curvedRuns.length, 1)
})
