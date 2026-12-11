// SPDX-License-Identifier: AGPL-3.0-only
// The feature graph from upstream answers recorded on the synthetic fixtures,
// whose true geometry is known.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFeatureGraph, mirrorTwins, poseGraph } from '../src/core/feature-graph.ts'
import { readingsFrom } from '../src/upstream-adapter/index.ts'

const graphOf = (name: string) => {
  const r = JSON.parse(readFileSync(new URL(`./data/${name}.readings.json`, import.meta.url), 'utf8'))
  return buildFeatureGraph(readingsFrom(r.scan, r.qa, r.segment))
}
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`)

test('plate with a hole: six faces, one Ø10 hole through at (30, 20), depth 8, mirror planes', () => {
  const g = graphOf('plate-hole')
  assert.equal(g.cylinders.length, 1, JSON.stringify(g.cylinders))
  const [h] = g.cylinders
  assert.equal(h.kind, 'hole')
  near(h.radius, 5, 0.03, 'radius')
  near(Math.abs(h.axis[2]), 1, 0.001, 'axis along z')
  near(h.point[0], 30, 0.05, 'axis x')
  near(h.point[1], 20, 0.05, 'axis y')
  near(h.to - h.from, 8, 0.1, 'through the 8 mm')
  assert.equal(g.planes.length, 6, g.planes.map((p) => `${p.normal} ${p.area}`).join(' | '))
  const z = g.extrusions.find((e) => Math.abs(e.dir[2]) > 0.99)!
  near(z.depth, 8, 0.02, 'extrusion depth along z')
  const mirrors = g.symmetries.map((s) => `${s.normal.map(Math.round)}@${Math.round(s.offset)}`).sort()
  assert.deepEqual(mirrors, ['0,0,1@4', '0,1,0@20', '1,0,0@30'])
  // The hole is central: every one of the three mirrors the whole plate onto itself.
  for (const s of g.symmetries) assert.equal(s.matchedPct, 100, JSON.stringify(s))
  assert.ok(JSON.stringify(g).length < 6000, 'compact enough to hand to the planner')
})

test('stepped shaft: two coaxial bosses Ø30 and Ø16 on one axis, end faces at 0, 10, 25', () => {
  const g = graphOf('stepped-shaft')
  const bosses = g.cylinders.filter((c) => c.kind === 'boss').sort((a, b) => b.radius - a.radius)
  assert.equal(bosses.length, 2, JSON.stringify(g.cylinders))
  near(bosses[0].radius, 15, 0.03, 'collar')
  near(bosses[1].radius, 8, 0.03, 'shaft')
  near(bosses[0].to - bosses[0].from, 10, 0.3, 'collar height')
  near(bosses[1].to - bosses[1].from, 15, 0.3, 'shaft length')
  assert.equal(g.axes.length, 1, 'one axis')
  assert.deepEqual(g.axes[0].radii.map((r) => Math.round(r)), [15, 8])
  assert.deepEqual(g.axes[0].of?.sort(), bosses.map((b) => b.id).sort(), 'the coaxial cylinders named')
  near(Math.hypot(g.axes[0].point[0], g.axes[0].point[1]), 0, 0.05, 'on the z axis')
  const heights = g.planes.filter((p) => Math.abs(p.normal[2]) > 0.99).map((p) => Math.round(Math.abs(p.offset))).sort((a, b) => a - b)
  assert.deepEqual(heights, [0, 10, 25])
})

/** A curved strip of a radius-5 cylinder on the z axis, centred at angle `deg`, spanning z0..z1;
 *  inward: its normal looks at the axis (a hole), else away from it (a boss). */
const strip = (id: number, deg: number, z0: number, z1: number, inward: boolean) => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
  const edge = (d: number) => [5 * Math.cos(((deg + d) * Math.PI) / 180), 5 * Math.sin(((deg + d) * Math.PI) / 180)]
  const xs = [edge(-30), edge(30), [5 * c, 5 * s]]
  return {
    id,
    normal: inward ? [-c, -s, 0] : [c, s, 0],
    point: [5 * c, 5 * s, (z0 + z1) / 2],
    sigma: 0.01,
    area: 50,
    box: { min: [Math.min(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), z0], max: [Math.max(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[1])), z1] },
    curved: true,
  }
}
const readings = (regions: ReturnType<typeof strip>[], runs: { regions: number[]; axis: number[] }[]) => ({
  bounds: { min: [-10, -10, 0], max: [10, 10, 10] },
  noise: null,
  notes: [],
  regions,
  curvedRuns: runs.map((r) => ({ regions: r.regions, area: 50 * r.regions.length, cylinder: { radius: 5, axis: r.axis, sigma: 0.01 } })),
})

test('a single-strip round surface is a boss or a hole by the side its axis is on', () => {
  for (const [inward, kind] of [[false, 'boss'], [true, 'hole']] as const) {
    const [c] = buildFeatureGraph(readings([strip(1, 0, 0, 10, inward)], [{ regions: [1], axis: [0, 0, 1] }])).cylinders
    assert.equal(c.kind, kind)
    near(Math.hypot(c.point[0], c.point[1]), 0, 1e-6, `${kind} axis on the z axis, not 2R off`)
  }
})

test('runs of one cylinder whose axes point opposite ways merge over their whole length', () => {
  const g = buildFeatureGraph(
    readings(
      [strip(1, 0, 0, 4, true), strip(2, 180, 0, 4, true), strip(3, 0, 6, 10, true), strip(4, 180, 6, 10, true)],
      [
        { regions: [1, 2], axis: [0, 0, 1] },
        { regions: [3, 4], axis: [0, 0, -1] },
      ],
    ),
  )
  assert.equal(g.cylinders.length, 1, JSON.stringify(g.cylinders))
  const [h] = g.cylinders
  assert.equal(h.kind, 'hole')
  assert.deepEqual([h.from, h.to], [0, 10])
})

test('mirror twins across a plane: opposite walls and holes paired, a straddling face its own, an off-side rib and boss not', () => {
  const box = (min: number[], max: number[]) => ({ min, max })
  const plane = (id: string, normal: number[], offset: number, area: number, b: { min: number[]; max: number[] }) => ({ id, normal, offset, area, sigma: 0.01, box: b })
  const planes = [
    plane('P1', [0, 0, 1], 5, 800, box([-20, -10, 5], [20, 10, 5])),
    plane('P2', [1, 0, 0], 20, 100, box([20, -10, 0], [20, 10, 5])),
    plane('P3', [-1, 0, 0], 20, 100, box([-20, -10, 0], [-20, 10, 5])),
    plane('P4', [0, 1, 0], 10, 50, box([0, 10, 0], [20, 10, 5])),
  ]
  const cyl = (id: string, kind: 'hole' | 'boss', radius: number, x: number, y: number, area: number) => ({ id, kind, radius, axis: [0, 0, 1], point: [x, y, 0], from: 0, to: 5, sigma: 0.01, area })
  const cyls = [cyl('C1', 'hole', 3, 8, 0, 94), cyl('C2', 'hole', 3, -8, 0, 94), cyl('C3', 'boss', 2, 5, 5, 30)]
  const r = mirrorTwins({ normal: [1, 0, 0], offset: 0 }, planes, cyls)
  assert.deepEqual(r.twins, [['P2', 'P3'], ['C1', 'C2']])
  // P1 (its own twin), P2+P3 and C1+C2 of 1268 mm² in all.
  assert.equal(r.matchedPct, 93.7)
  assert.deepEqual(mirrorTwins({ normal: [0, 1, 0], offset: 0 }, planes, cyls).twins, [], 'across y: the rib and the boss break it')
})

// ---- The graph moved into the aligned frame --------------------------------------

/** A quarter turn about z, then moved: (x, y, z) goes to (100 - y, x, z + 5). */
const turn = { r: [0, -1, 0, 1, 0, 0, 0, 0, 1], t: [100, 0, 5] }
const size = { min: [60, 0, 5], max: [100, 60, 13] }

test('a graph posed as the scan was aligned: places and offsets move, ids and sizes stay', () => {
  const g = graphOf('plate-hole')
  const p = poseGraph(g, turn, size)
  assert.deepEqual(p.planes.map((x) => [x.id, x.area]), g.planes.map((x) => [x.id, x.area]))
  assert.deepEqual(p.size, size)
  const [h] = p.cylinders
  near(h.radius, g.cylinders[0].radius, 0, 'radius')
  near(h.point[0], 80, 0.05, 'hole (30, 20) lands at x 80')
  near(h.point[1], 30, 0.05, 'hole lands at y 30')
  near(Math.abs(h.axis[2] * h.from), 5, 0.1, 'the hole starts at the moved underside')
  near(Math.abs(h.to - h.from), 8, 0.1, 'its length stays')
  const top = p.planes.find((x) => x.normal[2] > 0.99)!
  near(top.offset, 13, 0.05, 'the top face at z 8 + 5')
  for (const x of p.planes) for (const k of [0, 1, 2]) assert.ok(x.box.min[k] <= x.box.max[k], `${x.id} box in order`)
  assert.match(p.notes.at(-1)!, /boxes .* looser/)
})

test('posed there and back, the graph is the one it was', () => {
  const g = graphOf('stepped-shaft')
  const back = { r: [0, 1, 0, -1, 0, 0, 0, 0, 1], t: [0, 100, -5] }
  const p = poseGraph(poseGraph(g, turn, size), back, g.size)
  p.planes.forEach((x, i) => near(x.offset, g.planes[i].offset, 0.002, x.id))
  p.cylinders.forEach((x, i) => x.point.forEach((v, k) => near(v, g.cylinders[i].point[k], 0.002, x.id)))
})

test('cones, spheres, tori, freeforms, mirrors and a ring of holes are posed too', () => {
  const p = poseGraph(
    {
      size, noise: null, planes: [], cylinders: [],
      axes: [{ id: 'A1', dir: [1, 0, 0], point: [0, 20, 3], radii: [2] }],
      extrusions: [{ dir: [1, 0, 0], depth: 7, planes: ['P1', 'P2'] }],
      symmetries: [{ normal: [1, 0, 0], offset: 30, planes: [] }, { normal: [0, 1, 0], offset: 20, planes: [] }],
      patterns: [{ kind: 'circular', of: ['C1'], count: 4, detail: '4 × Ø5 on a circle Ø20 about 30, 20, 0' }, { kind: 'linear', of: ['C2'], count: 2, detail: '2 × Ø3' }],
      cones: [{ id: 'K1', apex: [30, 20, 0], axis: [1, 0, 0], halfAngleDeg: 10, sigma: 0, area: 1 }],
      spheres: [{ id: 'S1', center: [1, 2, 3], radius: 4, sigma: 0, area: 1 }],
      tori: [{ id: 'T1', center: [1, 2, 3], axis: [0, 1, 0], radius: 4, minor: 1, sigma: 0, area: 1 }],
      freeforms: [{ id: 'F1', box: { min: [0, 0, 0], max: [10, 20, 30] }, area: 1, along: [1, 0, 0] }],
      notes: [],
    },
    turn,
    size,
  )
  assert.deepEqual(p.axes[0].dir, [0, 1, 0])
  assert.deepEqual(p.axes[0].point, [80, 0, 8], 'the point of the moved axis nearest the new origin')
  assert.deepEqual(p.extrusions[0], { dir: [0, 1, 0], depth: 7, planes: ['P1', 'P2'] })
  assert.deepEqual(p.symmetries.map((m) => [m.normal, m.offset]), [[[0, 1, 0], 30], [[-1, 0, 0], -80]])
  assert.deepEqual(p.patterns.map((x) => x.detail), ['4 × Ø5 on a circle Ø20 about 80, 30, 5', '2 × Ø3'])
  assert.deepEqual([p.cones![0].apex, p.cones![0].axis], [[80, 30, 5], [0, 1, 0]])
  assert.deepEqual(p.spheres![0].center, [98, 1, 8])
  assert.deepEqual([p.tori![0].center, p.tori![0].axis], [[98, 1, 8], [-1, 0, 0]])
  assert.deepEqual(p.freeforms![0], { id: 'F1', box: { min: [80, 0, 5], max: [100, 10, 13] }, area: 1, along: [0, 1, 0] })
  assert.equal('cones' in poseGraph(graphOf('plate-hole'), turn, size), false, 'a kind the part has none of stays left out')
})

test('a flat face turned askew keeps a thin box: held to its own plane and to the part', () => {
  // A 100 × 100 face square to (1, 1, 0)/√2, turned 45° about z so that it faces x: its turned box alone is 141 mm deep.
  const h = Math.SQRT1_2
  const g = { ...graphOf('plate-hole'), planes: [{ id: 'P1', normal: [h, h, 0], offset: 0, area: 1, sigma: 0.01, box: { min: [-50, -50, 0], max: [50, 50, 40] } }] }
  const [p] = poseGraph(g, { r: [h, h, 0, -h, h, 0, 0, 0, 1], t: [5, 0, 0] }, { min: [-100, -60, 0], max: [100, 60, 40] }).planes
  near(p.normal[0], 1, 1e-4, 'faces x')
  near(p.box.min[0], 5, 0.1, 'thin along x, at its offset')
  near(p.box.max[0], 5, 0.1, 'thin along x, at its offset')
  assert.deepEqual([p.box.min[1], p.box.max[1]], [-60, 60], 'no wider than the part')
})
