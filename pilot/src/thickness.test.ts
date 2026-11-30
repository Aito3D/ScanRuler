// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/thickness.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry, PlaneGeometry } from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { thicknessStats, wallThickness } from './thickness.ts'

/** A closed 20 × 20 × 4 plate, its faces split so that each big face has a vertex in its middle. */
const plate = () => new BoxGeometry(20, 20, 4, 4, 4, 2)

/** The vertices at the middle of the top and bottom faces. */
function middles(g: BoxGeometry): number[] {
  const p = g.getAttribute('position')
  const out: number[] = []
  for (let i = 0; i < p.count; i++) if (p.getX(i) === 0 && p.getY(i) === 0 && Math.abs(p.getZ(i)) === 2) out.push(i)
  return out
}

test('a plate reads its own thickness in the middle of its faces', () => {
  const g = plate()
  const t = wallThickness(g)
  const at = middles(g)
  assert.equal(at.length, 2)
  for (const i of at) assert.ok(Math.abs(t[i] - 4) < 1e-4, `vertex ${i}: ${t[i]}`)
})

test('a plate saved inside out reads the same', () => {
  const g = plate()
  const idx = g.getIndex()!
  for (let k = 0; k < idx.count; k += 3) {
    const b = idx.getX(k + 1)
    idx.setX(k + 1, idx.getX(k + 2))
    idx.setX(k + 2, b)
  }
  g.deleteAttribute('normal')
  const t = wallThickness(g)
  for (const i of middles(g)) assert.ok(Math.abs(t[i] - 4) < 1e-4, `vertex ${i}: ${t[i]}`)
})

test('a welded scan (shared vertices, averaged normals) still reads the plate', () => {
  const g = mergeVertices(plate().deleteAttribute('normal').deleteAttribute('uv'))
  const t = wallThickness(g)
  const p = g.getAttribute('position')
  for (let i = 0; i < p.count; i++) if (p.getX(i) === 0 && p.getY(i) === 0) assert.ok(Math.abs(t[i] - 4) < 1e-4, `${t[i]}`)
})

test('an open sheet has no thickness', () => {
  const t = wallThickness(new PlaneGeometry(10, 10, 2, 2))
  assert.ok(t.every((v) => Number.isNaN(v)))
})

test('stats skip missing readings', () => {
  const s = thicknessStats(new Float32Array([2, NaN, 0.5, 1, 9]), 1, 6)
  assert.deepEqual([s.thinnest, s.under, s.total, s.top], [0.5, 1, 4, 3])
  // Bins of 0.5 mm over 0 … 3 mm; 9 mm, past the bar, lands in the last.
  assert.deepEqual(s.bins, [0, 1, 1, 0, 1, 1])
  // A minimum set low: the scale follows the walls (95th percentile), not 3 × the minimum.
  const walls = new Float32Array(100).map((_, i) => 2 + i / 20)
  const low = thicknessStats(walls, 0.3, 10)
  assert.ok(Math.abs(low.top - 6.7) < 1e-5, String(low.top))
  assert.ok(low.bins.filter((b) => b > 0).length >= 6, `spread: ${low.bins}`)
  // One stray reading in 200 does not set the thinnest wall.
  const many = new Float32Array(200).fill(3)
  many[7] = 0.001
  assert.equal(thicknessStats(many, 1).thinnest, 3)
  assert.deepEqual(thicknessStats(new Float32Array([NaN]), 1, 2), { thinnest: null, under: 0, total: 0, top: 3, bins: [0, 0] })
})

test('an open plate reads the same wherever it lies: the winding is judged from its centre, not the origin', () => {
  for (const x of [0, 300]) {
    const g = plate()
    // The +x side left out: the plate is open there.
    const idx = g.getIndex()!
    g.setIndex(Array.from(idx.array).slice(g.groups[0].count))
    g.translate(x, 0, 0)
    const t = wallThickness(g)
    const p = g.getAttribute('position')
    const at: number[] = []
    for (let i = 0; i < p.count; i++) if (p.getX(i) === x && p.getY(i) === 0 && Math.abs(p.getZ(i)) === 2) at.push(i)
    assert.equal(at.length, 2)
    for (const i of at) assert.ok(Math.abs(t[i] - 4) < 1e-4, `at x ${x}, vertex ${i}: ${t[i]}`)
  }
})

test('stats count those under the minimum by bisection, the same each time the minimum moves', () => {
  const t = new Float32Array([3, 1, NaN, 2, 2, 5])
  assert.deepEqual([0.5, 1, 2, 2.5, 6].map((m) => thicknessStats(t, m).under), [0, 0, 1, 3, 5])
})
