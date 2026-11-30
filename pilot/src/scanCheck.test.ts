// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/scanCheck.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry } from 'three'
import { checkScan, checkTriangles, readStl } from './scanCheck.ts'

/** A box as an STL's triangle soup: every triangle its own three corners. */
function boxSoup(w: number, h: number, d: number, at = 0): Float32Array {
  const g = new BoxGeometry(w, h, d).toNonIndexed()
  const p = g.getAttribute('position').array as Float32Array
  return p.map((v, i) => (i % 3 === 0 ? v + at : v))
}

function binaryStl(tri: Float32Array): ArrayBuffer {
  const n = tri.length / 9
  const view = new DataView(new ArrayBuffer(84 + n * 50))
  view.setUint32(80, n, true)
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) view.setFloat32(84 + t * 50 + 12 + k * 4, tri[t * 9 + k], true)
  return view.buffer
}

function asciiStl(tri: Float32Array): ArrayBuffer {
  const lines = ['solid part']
  for (let t = 0; t < tri.length / 9; t++) {
    lines.push('facet normal 0 0 0', 'outer loop')
    for (let k = 0; k < 3; k++) lines.push(`vertex ${tri[t * 9 + k * 3]} ${tri[t * 9 + k * 3 + 1]} ${tri[t * 9 + k * 3 + 2]}`)
    lines.push('endloop', 'endfacet')
  }
  lines.push('endsolid part')
  return new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer
}

test('a closed box: 12 triangles, its size, no holes, one piece, millimetres', () => {
  const c = checkTriangles(boxSoup(40, 20, 12))
  assert.deepEqual(c, { triangles: 12, size: [40, 20, 12], openEdges: 0, nonManifold: 0, pieces: 1, units: null })
})

test('binary and ASCII STL read the same triangles', () => {
  const tri = boxSoup(40, 20, 12)
  assert.deepEqual(readStl(binaryStl(tri)), tri)
  assert.deepEqual(readStl(asciiStl(tri)), tri)
  assert.equal(readStl(new TextEncoder().encode('not a mesh').buffer as ArrayBuffer), null)
})

test('a missing face shows as open edges', () => {
  const c = checkTriangles(boxSoup(40, 20, 12).slice(18))
  assert.equal(c.triangles, 10)
  assert.equal(c.openEdges, 4)
})

test('two boxes apart are two pieces', () => {
  const two = new Float32Array([...boxSoup(10, 10, 10), ...boxSoup(10, 10, 10, 50)])
  assert.equal(checkTriangles(two).pieces, 2)
})

test('a part 40 mm long saved in metres is flagged', () => {
  assert.equal(checkTriangles(boxSoup(0.04, 0.02, 0.012)).units, 'metres')
  assert.equal(checkTriangles(boxSoup(40000, 20, 12)).units, 'huge')
})

test('only STL is checked for now', () => {
  const buf = binaryStl(boxSoup(40, 20, 12))
  assert.equal(checkScan('part.STL', buf)?.triangles, 12)
  assert.equal(checkScan('part.ply', buf), null)
})

test('a part a few units long is suggested as inches: from 2 up to 10, so 51 to 254 mm', () => {
  assert.equal(checkTriangles(boxSoup(1.9, 1, 1)).units, 'metres')
  assert.equal(checkTriangles(boxSoup(2, 1, 1)).units, 'inches')
  assert.equal(checkTriangles(boxSoup(9.9, 1, 1)).units, 'inches')
  assert.equal(checkTriangles(boxSoup(10, 1, 1)).units, null)
})

test('a binary STL with trailing bytes still reads, unless its header says "solid"', () => {
  const tri = boxSoup(40, 20, 12)
  const exact = new Uint8Array(binaryStl(tri))
  const padded = new Uint8Array(exact.length + 7)
  padded.set(exact)
  assert.deepEqual(readStl(padded.buffer), tri)
  padded.set(new TextEncoder().encode('solid'))
  assert.equal(readStl(padded.buffer), null, 'an ASCII header, and no vertex lines')
})
