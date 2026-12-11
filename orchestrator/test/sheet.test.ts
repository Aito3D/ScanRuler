// SPDX-License-Identifier: AGPL-3.0-only
// The measurement sheet: where the scan is cut, and what the agent is given to read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFeatureGraph } from '../src/core/feature-graph.ts'
import { chooseCuts, directionsOf, sheetText, type Cut, type Outline } from '../src/core/sheet.ts'
import { readingsFrom } from '../src/upstream-adapter/index.ts'
import type { FeatureGraph } from '../../shared/src/journal.ts'

const graphOf = (name: string) => {
  const r = JSON.parse(readFileSync(new URL(`./data/${name}.readings.json`, import.meta.url), 'utf8'))
  return buildFeatureGraph(readingsFrom(r.scan, r.qa, r.segment))
}
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`)

let ids = 0
/** A flat face; its box is a point on it, all the sheet reads of where along the normal it lies. */
const face = (normal: number[], offset: number, area: number): FeatureGraph['planes'][number] => {
  const p = normal.map((v) => v * offset)
  return { id: `P${++ids}`, normal, offset, area, sigma: 0.01, box: { min: p, max: p } }
}
/** A cylinder round all its turn unless `turn` says less. */
const round = (axis: number[], point: number[], radius: number, length: number, turn = 1): FeatureGraph['cylinders'][number] => ({ id: `C${++ids}`, kind: 'hole', radius, axis, point, from: 0, to: length, sigma: 0.01, area: 2 * Math.PI * radius * length * turn })
const graph = (planes: FeatureGraph['planes'], cylinders: FeatureGraph['cylinders'] = []): FeatureGraph => ({ size: { min: [-50, -50, -50], max: [50, 50, 50] }, noise: 0.01, planes, cylinders, axes: [], extrusions: [], symmetries: [], patterns: [], notes: [] })
const [x, y, z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const minus = (v: number[]) => v.map((c) => -c)
const both = (n: number[], from: number, to: number, area: number) => [face(minus(n), -from, area), face(n, to, area)]
/** 18° about x: the way a leaning wall rises, and what it faces. */
const [s, c] = [Math.sin(Math.PI / 10), Math.cos(Math.PI / 10)]
const rise = [0, -s, c]
const across = [0, c, s]
const dot = (a: number[], b: number[]) => a.reduce((t, v, i) => t + v * b[i], 0)
const names = (cuts: Cut[]) => cuts.map((k) => k.name)
const T = 0.3
const cutsOf = (g: FeatureGraph, mapped = {}) => chooseCuts(g, directionsOf(g), mapped, T)

test('a square part is cut along the world axes, the one with the most flat area first', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 4000), ...both(x, 0, 40, 800), ...both(y, 0, 100, 500)]))
  assert.equal(d.primary, 'z')
  assert.deepEqual(d.dirs.map((k) => [k.along, k.area]), [['z', 8000], ['x', 1600], ['y', 1000]])
})

test('walls and a hole that lean give two directions more: along the hole, and square to it', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 3000), ...both(across, 0, 4, 1000), ...both(rise, 0, 30, 400)], [round(rise, [0, 0, 0], 8, 10)]))
  const [L, M] = ['L', 'M'].map((k) => d.dirs.find((q) => q.along === k)!)
  near(Math.abs(dot(L.dir, rise)), 1, 1e-6, 'L along the hole')
  near(Math.abs(dot(M.dir, across)), 1, 1e-6, 'M across the walls')
  near(dot(L.dir, M.dir), 0, 1e-9, 'square to each other')
})

test('little flat area off the axes is no direction of its own', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 4600), ...both(across, 0, 4, 400)], [round(rise, [0, 0, 0], 8, 10)]))
  assert.deepEqual(d.dirs.map((k) => k.along), ['z', 'x', 'y'])
})

test('leaning faces with no hole: the largest family of them gives the direction', () => {
  const d = directionsOf(graph([...both(z, 0, 10, 2000), ...both(across, 0, 4, 1000), ...both(rise, 0, 30, 300)]))
  near(Math.abs(dot(d.dirs.find((k) => k.along === 'L')!.dir, across)), 1, 1e-6, 'L')
})

test('several leaning cylinders a little apart are one direction, weighted by their area', () => {
  const lean = (deg: number) => [0, -Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)]
  const d = directionsOf(graph([...both(z, 0, 10, 2000), ...both(across, 0, 4, 1000)], [round(lean(17), [0, 0, 0], 8, 10), round(minus(lean(19)), [20, 0, 0], 8, 10)]))
  near(Math.abs(dot(d.dirs.find((k) => k.along === 'L')!.dir, lean(18))), 1, 1e-5, 'half way')
})

test('a ball, with no flat face at all, still has the world axes and no cut', () => {
  const g = graph([])
  assert.deepEqual(directionsOf(g), { primary: 'z', dirs: [{ along: 'z', dir: z, area: 0 }, { along: 'x', dir: x, area: 0 }, { along: 'y', dir: y, area: 0 }] })
  assert.deepEqual(cutsOf(g), [])
})

test('plate with a hole: one cut through the hole, one in the thickness', () => {
  const cuts = cutsOf(graphOf('plate-hole'))
  assert.deepEqual(cuts.find((k) => k.along === 'z'), { name: 'Z4', along: 'z', offset: 4, why: 'material' })
  assert.deepEqual(cuts[0], { name: 'X30', along: 'x', offset: 30, why: 'axis' })
})

test('the material of a tray’s floor is cut before the room above it', () => {
  const g = graph([face(minus(z), 0, 1000), face(z, 3, 900), face(z, 20, 100)])
  assert.deepEqual(cutsOf(g).map((k) => [k.name, k.why]), [['Z1.5', 'material'], ['Z11.5', 'gap']])
})

test('faces closer than two tolerances are not cut between', () => {
  assert.deepEqual(cutsOf(graph(both(z, 0, 0.5, 100))), [])
})

test('at most five cuts along the main direction, fourteen in all, those through an axis kept', () => {
  const many = (n: number[], k: number, area: number) => Array.from({ length: k }, (_, i) => face(i % 2 ? n : minus(n), (i % 2 ? 1 : -1) * i * 5, area))
  const g = graph([...many(z, 12, 500), ...many(x, 12, 40), ...many(y, 12, 50), ...many(rise, 12, 200), ...many(across, 12, 200)], [round(z, [3, 4, 0], 5, 10), round(z, [13, 14, 0], 4, 10), round(x, [0, 23, 24], 3, 10)])
  const cuts = cutsOf(g)
  assert.equal(cuts.filter((k) => k.along === 'z').length, 5)
  assert.equal(cuts.length, 14, names(cuts).join(' '))
  assert.equal(cuts.filter((k) => k.why === 'axis').length, 3)
  assert.deepEqual(cuts.map((k) => k.why), [...cuts.map((k) => k.why)].sort((a, b) => ['axis', 'material', 'gap'].indexOf(a) - ['axis', 'material', 'gap'].indexOf(b)), 'in order of use')
  assert.equal(new Set(names(cuts)).size, cuts.length)
  assert.equal(cuts.some((k) => k.along === 'x' && k.why !== 'axis'), false, 'the direction with the least flat area gives way first')
})

test('a level only the height map saw is cut to; one that repeats a face is not a second', () => {
  const g = graph(both(z, 0, 10, 1000))
  assert.deepEqual(names(cutsOf(g, { z: [{ at: 10.4, facing: 1 }] })), ['Z5'])
  assert.deepEqual(names(cutsOf(g, { z: [{ at: 30, facing: 1 }] })), ['Z5', 'Z20'])
})

test('a turned part, all round and no flat face, is cut through its axis', () => {
  const [cut, ...rest] = cutsOf(graph([], [round(z, [7, -16, 0], 30, 10)]))
  assert.deepEqual(rest, [])
  assert.deepEqual(cut, { name: 'X7', along: 'x', offset: 7, why: 'axis' })
})

test('a wide corner arc is not taken for a hole, however large', () => {
  const g = graph([], [round(z, [40, 40, 0], 32, 34, 0.105), round(z, [0, 0, 0], 8.2, 10, 0.21)])
  assert.deepEqual(names(cutsOf(g)), ['X0'])
})

test('a hole that leans is cut along a plane that holds its axis; names carry a minus and one decimal', () => {
  const g = graph([...both(z, 0, 5, 2000), ...both(across, 10, 14, 1000)], [round(rise, [-16, 0, 0], 8, 10)])
  const cuts = cutsOf(g)
  assert.equal(cuts[0].name, 'X-16')
  assert.ok(names(cuts).includes('Z2.5'), names(cuts).join(' '))
  // The direction's sign is the sheet's to choose.
  assert.ok(names(cuts).some((n) => n === 'M12' || n === 'M-12'), names(cuts).join(' '))
})

// ---- The text --------------------------------------------------------------------

const outline = (name: string, n = 1): Outline => ({
  cut: { name, along: 'z', offset: Number(name.slice(1)), why: 'material' }, normal: z, u: x, v: y,
  chains: Array.from({ length: n }, () => ({ closed: true, pieces: [{ kind: 'line', a: [0, 0], b: [10, 0] }, { kind: 'arc', a: [10, 0], b: [0, 10], center: [5, 5], radius: 5 }] })),
})
const empty = { outlines: [], levels: [], draft: null, failed: [] }

test('an outline reads as its plane, its axes and its lines and arcs, two decimals', () => {
  const t = sheetText({ ...empty, outlines: [outline('Z2.5')], failed: ['X7'], levels: [{ along: 'z', from: '+', at: 12.311, sigma: 0.15, area: 1553.2, box: { min: [-88, -23], max: [15, 67] } }], draft: { pull: rise, walls: [{ deg: 0.661, sigma: 0.016, facing: [0, 0.95, 0.31], at: [-31, 43, 23], area: 587 }] } })
  assert.match(t, /Z2\.5: plane z = 2\.5, u \(1, 0, 0\), v \(0, 1, 0\)/)
  assert.match(t, /closed: line \(0\.00, 0\.00\) \(10\.00, 0\.00\); arc c \(5\.00, 5\.00\) r 5\.00 \(10\.00, 0\.00\) \(0\.00, 10\.00\)/)
  assert.match(t, /Not read: X7/)
  assert.match(t, /12\.31/)
  assert.match(t, /0\.66°/)
})

test('a sheet too long leaves out whole outlines, the last chosen first, and names them', () => {
  const t = sheetText({ ...empty, outlines: [outline('Z1', 4), outline('Z2', 4), outline('Z3', 40)] }, 2500)
  assert.ok(t.length <= 2500, String(t.length))
  assert.equal(t.match(/closed: /g)?.length, 8, 'the two kept are whole')
  assert.match(t, /Z3: plane z = 3.*open, not listed here/)
})

test('nothing read is no sheet', () => {
  assert.equal(sheetText(empty), '')
  assert.equal(sheetText({ ...empty, failed: ['Z1'] }), '')
})
