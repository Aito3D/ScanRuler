// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { angleAt, readOne, relate, type Geo, type Reading } from './measure.ts'

const value = (r: Reading[], kind: string) => {
  const hit = r.find((x) => x.kind === kind) as { value?: number; deg?: number } | undefined
  return hit?.value ?? hit?.deg
}
const close = (a: number | undefined, b: number, what: string) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${what}: ${a} ≠ ${b}`)

test('a hole reads its diameter, an arc its radius, an edge its length', () => {
  close(value(readOne({ kind: 'cylinder', p: [0, 0, 0], axis: [0, 0, 1], r: 5 }).readings, 'diameter'), 10, 'hole')
  close(value(readOne({ kind: 'circle', p: [0, 0, 0], axis: [0, 0, 1], r: 3, full: false }).readings, 'radius'), 3, 'arc')
  close(value(readOne({ kind: 'line', a: [0, 0, 0], b: [3, 4, 0] }).readings, 'length'), 5, 'edge')
})

test('two parallel lines read the distance between them, whichever point each was picked by', () => {
  const a: Geo = { kind: 'line', a: [0, 0, 0], b: [10, 0, 0] }
  const b: Geo = { kind: 'line', a: [-4, 7, 0], b: [20, 7, 0] }
  const m = relate(a, b)
  close(value(m.readings, 'distance'), 7, 'gap')
  close(value(m.readings, 'angle'), 0, 'angle')
})

test('two skew lines read their angle and their shortest distance', () => {
  const m = relate({ kind: 'line', a: [0, 0, 0], b: [1, 0, 0] }, { kind: 'line', a: [0, 0, 5], b: [0, 1, 5] })
  close(value(m.readings, 'angle'), 90, 'angle')
  close(value(m.readings, 'distance'), 5, 'distance')
})

test('two holes read the distance between their axes; a hole and a face its distance to the axis', () => {
  const h1: Geo = { kind: 'cylinder', p: [0, 0, 0], axis: [0, 0, 1], r: 4 }
  const h2: Geo = { kind: 'cylinder', p: [30, 40, 12], axis: [0, 0, -1], r: 4 }
  close(value(relate(h1, h2).readings, 'distance'), 50, 'axes')
  close(value(relate(h1, { kind: 'plane', p: [12, 0, 0], n: [1, 0, 0] }).readings, 'distance'), 12, 'axis to face')
})

test('planes: parallel ones by their distance, others by their angle', () => {
  const floor: Geo = { kind: 'plane', p: [0, 0, 0], n: [0, 0, 1] }
  close(value(relate(floor, { kind: 'plane', p: [5, 5, 8], n: [0, 0, -1] }).readings, 'distance'), 8, 'thickness')
  close(value(relate(floor, { kind: 'plane', p: [0, 0, 0], n: [0, 1, 1] }).readings, 'angle'), 45, 'chamfer')
  close(value(relate(floor, { kind: 'point', p: [1, 2, 3] }).readings, 'distance'), 3, 'point to plane')
})

test('circle centres, and the angle at a corner of three points', () => {
  const m = relate({ kind: 'circle', p: [0, 0, 0], axis: [0, 0, 1], r: 2, full: true }, { kind: 'circle', p: [3, 4, 0], axis: [0, 0, 1], r: 2, full: true })
  close(value(m.readings, 'distance'), 5, 'centres')
  close(angleAt([1, 0, 0], [0, 0, 0], [0, 2, 0]), 90, 'corner')
  close(angleAt([1, 0, 0], [0, 0, 0], [-1, 1, 0]), 135, 'obtuse')
})

const vec = (a: number[] | undefined, b: number[], what: string) => assert.ok(a && a.every((x, i) => Math.abs(x - b[i]) < 1e-9), `${what}: ${a} ≠ ${b}`)

test('one pick alone: a full circle and a sphere read their diameter, a face its unit normal', () => {
  close(value(readOne({ kind: 'circle', p: [1, 2, 3], axis: [0, 0, 1], r: 3, full: true }).readings, 'diameter'), 6, 'circle')
  close(value(readOne({ kind: 'sphere', p: [0, 0, 0], r: 2.5 }).readings, 'diameter'), 5, 'sphere')
  const n = readOne({ kind: 'plane', p: [0, 0, 0], n: [0, 3, 4] }).readings.find((r) => r.kind === 'normal')
  vec(n?.kind === 'normal' ? n.n : undefined, [0, 0.6, 0.8], 'normal')
  const edge = readOne({ kind: 'line', a: [1, 1, 1], b: [1, 1, 4] })
  vec(edge.from, [1, 1, 1], 'edge from')
  vec(edge.to, [1, 1, 4], 'edge to')
})

test('two points: their distance and the size of each axis step, unsigned', () => {
  const m = relate({ kind: 'point', p: [5, 1, 0] }, { kind: 'sphere', p: [2, 5, -12], r: 1 })
  close(value(m.readings, 'distance'), 13, 'distance')
  const d = m.readings.find((r) => r.kind === 'delta')
  vec(d?.kind === 'delta' ? d.d : undefined, [3, 4, 12], 'delta')
  vec(m.from, [5, 1, 0], 'from')
  vec(m.to, [2, 5, -12], 'to the sphere centre')
})

test('a point and a line or a plane: the distance to its foot, whichever was picked first', () => {
  const line: Geo = { kind: 'line', a: [0, 0, 0], b: [10, 0, 0] }
  const m = relate(line, { kind: 'point', p: [25, 3, 4] })
  close(value(m.readings, 'distance'), 5, 'to the line, past its end')
  vec(m.from, [25, 3, 4], 'drawn from the point')
  vec(m.to, [25, 0, 0], 'to its foot on the infinite line')
  const hole: Geo = { kind: 'cylinder', p: [0, 0, 7], axis: [0, 0, 2], r: 4 }
  close(value(relate({ kind: 'circle', p: [6, 8, 0], axis: [0, 0, 1], r: 1, full: true }, hole).readings, 'distance'), 10, 'circle centre to axis')
  const flipped = relate({ kind: 'plane', p: [0, 0, 2], n: [0, 0, -1] }, { kind: 'point', p: [1, 1, -3] })
  close(value(flipped.readings, 'distance'), 5, 'below a downward face')
  vec(flipped.to, [1, 1, 2], 'foot on the face')
})

test('a line and a face: parallel reads its height above it, otherwise its angle to it', () => {
  const floor: Geo = { kind: 'plane', p: [0, 0, 0], n: [0, 0, 1] }
  const level = relate(floor, { kind: 'line', a: [0, 0, 6], b: [3, 4, 6] })
  close(value(level.readings, 'distance'), 6, 'height')
  close(value(level.readings, 'angle'), 0, 'level')
  const ramp = relate({ kind: 'line', a: [0, 0, 0], b: [Math.sqrt(3), 0, 1] }, floor)
  close(value(ramp.readings, 'angle'), 30, 'ramp')
  assert.equal(value(ramp.readings, 'distance'), undefined, 'a crossing line has no distance')
  close(value(relate({ kind: 'cylinder', p: [0, 0, 0], axis: [0, 0, -1], r: 2 }, floor).readings, 'angle'), 90, 'upright axis')
})

test('lines: opposite senses are parallel, crossing ones meet at distance 0, and the 0.5° tolerance holds', () => {
  const a: Geo = { kind: 'line', a: [0, 0, 0], b: [10, 0, 0] }
  close(value(relate(a, { kind: 'line', a: [10, 3, 0], b: [0, 3, 0] }).readings, 'distance'), 3, 'antiparallel')
  const cross = relate(a, { kind: 'line', a: [5, -5, 0], b: [5, 5, 0] })
  close(value(cross.readings, 'distance'), 0, 'crossing')
  vec(cross.from, [5, 0, 0], 'where they cross')
  const tilt = (degs: number): Geo => ({ kind: 'line', a: [0, 2, 0], b: [Math.cos((degs * Math.PI) / 180), 2 + Math.sin((degs * Math.PI) / 180), 0] })
  const near = relate(a, tilt(0.4))
  assert.ok(near.readings[0].kind === 'distance', 'under the tolerance: parallel, the distance first')
  // Measured from the first line's middle to the slightly tilted second: 2 give or take the tilt over 5.
  assert.ok(Math.abs(value(near.readings, 'distance')! - 2) < 5 * Math.sin((0.4 * Math.PI) / 180) + 1e-9)
  assert.ok(relate(a, tilt(0.6)).readings[0].kind === 'angle', 'over it: an angle first')
})
