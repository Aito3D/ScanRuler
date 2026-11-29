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
