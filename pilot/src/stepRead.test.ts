// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OcctKernel } from 'occt-wasm'
import { readStep } from './stepRead.ts'

test('a STEP reads into faces and edges that name their exact geometry', async () => {
  const k = await OcctKernel.init()
  // A 40 × 30 × 10 block with a Ø10 hole through it.
  const part = k.cut(k.makeBox(40, 30, 10), k.translate(k.makeCylinder(5, 30), 20, 15, -5))
  const step = new TextEncoder().encode(k.exportStep(part)).buffer as ArrayBuffer
  const m = readStep(k, step)
  assert.equal(m.faceOf.length, m.indices.length / 3, 'a face per triangle')
  assert.equal(m.edgeOf.length, m.edges.length / 6, 'an edge per segment')
  for (let f = 0; f < m.faceGeo.length; f++) assert.ok(m.faceOf.includes(f), `face ${f} has its triangles`)
  const kinds = m.faceGeo.map((g) => g?.kind).sort()
  assert.deepEqual(kinds, ['cylinder', 'plane', 'plane', 'plane', 'plane', 'plane', 'plane'])
  const hole = m.faceGeo.find((g) => g?.kind === 'cylinder')
  assert.ok(hole?.kind === 'cylinder' && Math.abs(hole.r - 5) < 1e-9)
  // Every triangle of the hole's face lies 5 mm from its axis.
  const f = m.faceGeo.indexOf(hole)
  for (let t = 0; t < m.faceOf.length; t++) {
    if (m.faceOf[t] !== f) continue
    const i = m.indices[t * 3]
    const r = Math.hypot(m.positions[i * 3] - 20, m.positions[i * 3 + 1] - 15)
    assert.ok(Math.abs(r - 5) < 0.01, `triangle ${t} at r ${r}`)
  }
  assert.equal(m.edgeGeo.filter((g) => g?.kind === 'circle').length, 2)
  assert.equal(m.edgeGeo.filter((g) => g?.kind === 'line').length, 13, 'the block’s twelve and the hole’s seam')
})

const kinds = (gs: ({ kind: string; full?: boolean } | null)[]) => {
  const n: Record<string, number> = {}
  for (const g of gs) {
    const k = g ? g.kind + (g.kind === 'circle' ? (g.full ? ' full' : ' arc') : '') : 'none'
    n[k] = (n[k] ?? 0) + 1
  }
  return n
}
const stepOf = (k: Awaited<ReturnType<typeof OcctKernel.init>>, s: Parameters<typeof k.exportStep>[0]) => new TextEncoder().encode(k.exportStep(s)).buffer as ArrayBuffer

test('rounded edges read as cylinders on the axis level with their middle, their ends as arcs, the corners as spheres', async () => {
  const k = await OcctKernel.init()
  const box = k.makeBox(40, 30, 10)
  const m = readStep(k, stepOf(k, k.fillet(box, k.getSubShapes(box, 'edge'), 2)))
  assert.deepEqual(kinds(m.faceGeo), { plane: 6, cylinder: 12, sphere: 8 })
  assert.deepEqual(kinds(m.edgeGeo), { line: 24, 'circle arc': 24 })
  for (const g of m.faceGeo) if (g?.kind === 'cylinder' || g?.kind === 'sphere') assert.ok(Math.abs(g.r - 2) < 1e-9)
  // The upright round at the origin's corner: its axis 2 in from both faces, the point halfway up.
  const upright = m.faceGeo.find((g) => g?.kind === 'cylinder' && Math.abs(Math.abs(g.axis[2]) - 1) < 1e-9 && g.p[0] < 20 && g.p[1] < 15)
  assert.ok(upright?.kind === 'cylinder')
  assert.ok([2, 2, 5].every((c, i) => Math.abs(upright.p[i] - c) < 1e-6), `axis point ${upright.p}`)
})

test('a surface the tools do not read is none, yet keeps its triangles; a sphere reads its centre and radius', async () => {
  const k = await OcctKernel.init()
  const cone = readStep(k, stepOf(k, k.makeCone(5, 0, 10)))
  assert.deepEqual(kinds(cone.faceGeo), { none: 1, plane: 1 })
  assert.deepEqual(kinds(cone.edgeGeo), { line: 1, 'circle full': 1 }, 'the seam and the base circle')
  const side = cone.faceGeo.indexOf(null)
  assert.ok(cone.faceOf.includes(side), 'the cone’s side is still drawn')
  const ball = readStep(k, stepOf(k, k.makeSphere(7)))
  assert.deepEqual(ball.faceGeo, [{ kind: 'sphere', p: [0, 0, 0], r: 7 }])
  assert.ok(ball.faceOf.every((f) => f === 0))
  // Every vertex of the mesh lies on the sphere, its normal pointing out.
  for (let i = 0; i < ball.positions.length; i += 3) {
    const r = Math.hypot(ball.positions[i], ball.positions[i + 1], ball.positions[i + 2])
    assert.ok(Math.abs(r - 7) < 0.06, `vertex at r ${r}`)
    const out = (ball.positions[i] * ball.normals[i] + ball.positions[i + 1] * ball.normals[i + 1] + ball.positions[i + 2] * ball.normals[i + 2]) / r
    assert.ok(out > 0.99, `normal ${out}`)
  }
})

test('what is not a STEP is refused', async () => {
  const k = await OcctKernel.init()
  assert.throws(() => readStep(k, new TextEncoder().encode('not a step file').buffer as ArrayBuffer))
})
