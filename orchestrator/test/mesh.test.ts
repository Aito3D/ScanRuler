// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binaryStl, block } from '../src/fixtures.ts'
import { decodeMesh, encodeMesh, loadScanMesh, signedDeviation } from '../src/mesh.ts'

const dir = mkdtempSync(join(tmpdir(), 'eitri-mesh-'))
const scanPath = join(dir, 'scan.stl')
writeFileSync(scanPath, binaryStl(block(40, 20, 12)))

test('the scan loads as one indexed mesh with shared vertices, and round-trips', () => {
  const m = loadScanMesh(scanPath)
  const tris = block(40, 20, 12).length
  assert.equal(m.index.length, tris * 3)
  assert.ok(m.positions.length / 3 < tris, 'vertices are shared, not three per triangle')
  const back = decodeMesh(encodeMesh(m))
  assert.deepEqual(back.positions, m.positions)
  assert.deepEqual(back.index, m.index)
})

test('signed deviation: zero on the model, negative inside it, positive outside, NaN out of reach', () => {
  const scan = loadScanMesh(scanPath).positions
  const at = (x: number, y: number, z: number) => {
    for (let i = 0; i < scan.length; i += 3) if (scan[i] === x && scan[i + 1] === y && scan[i + 2] === z) return i / 3
    throw new Error('no such vertex')
  }
  const same = signedDeviation(scan, null, Buffer.from(binaryStl(block(40, 20, 12))))
  assert.ok(same.every((d) => Math.abs(d) < 1e-4))
  // A model 0.2 longer in x: the scan's x = 40 face lies 0.2 inside it.
  const longer = signedDeviation(scan, null, Buffer.from(binaryStl(block(40.2, 20, 12))))
  assert.ok(Math.abs(longer[at(40, 10, 6)] + 0.2) < 1e-4, `inside: ${longer[at(40, 10, 6)]}`)
  // A model 0.3 shorter in z: the top face lies 0.3 outside it.
  const shorter = signedDeviation(scan, null, Buffer.from(binaryStl(block(40, 20, 11.7))))
  assert.ok(Math.abs(shorter[at(20, 10, 12)] - 0.3) < 1e-4, `outside: ${shorter[at(20, 10, 12)]}`)
  // The scan moved 0.5 up by its pose: the top face reads 0.5 outside.
  const posed = signedDeviation(scan, { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0.5] }, Buffer.from(binaryStl(block(40, 20, 12))))
  assert.ok(Math.abs(posed[at(20, 10, 12)] - 0.5) < 1e-4)
  const far = signedDeviation(scan, { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 100] }, Buffer.from(binaryStl(block(40, 20, 12))), 5)
  assert.ok(far.every((d) => Number.isNaN(d)))
})
