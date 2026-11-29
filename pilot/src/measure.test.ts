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
