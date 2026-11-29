// SPDX-License-Identifier: AGPL-3.0-only
// The feature graph from upstream answers recorded on the synthetic fixtures,
// whose true geometry is known.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFeatureGraph } from '../src/core/feature-graph.ts'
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
  near(Math.hypot(g.axes[0].point[0], g.axes[0].point[1]), 0, 0.05, 'on the z axis')
  const heights = g.planes.filter((p) => Math.abs(p.normal[2]) > 0.99).map((p) => Math.round(Math.abs(p.offset))).sort((a, b) => a - b)
  assert.deepEqual(heights, [0, 10, 25])
})
