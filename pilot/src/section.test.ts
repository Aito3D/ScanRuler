// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/section.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sectionSegments } from './section.ts'

// A unit cube, indexed: 8 corners, 12 triangles.
const CUBE = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]
const FACES = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]

const length = (s: Float32Array) => {
  let L = 0
  for (let i = 0; i < s.length; i += 6) L += Math.hypot(s[i + 3] - s[i], s[i + 4] - s[i + 1], s[i + 5] - s[i + 2])
  return L
}

test('a plane through the cube gives its square outline, on the plane', () => {
  const s = sectionSegments(CUBE, FACES, [0, 0, 1], -0.25)
  assert.equal(s.length / 6, 8)
  assert.ok(Math.abs(length(s) - 4) < 1e-6)
  for (let i = 2; i < s.length; i += 3) assert.ok(Math.abs(s[i] - 0.25) < 1e-6)
})

test('without an index every three vertices are a triangle; a plane missing the mesh gives nothing', () => {
  const soup = FACES.flatMap((v) => CUBE.slice(v * 3, v * 3 + 3))
  assert.ok(Math.abs(length(sectionSegments(soup, null, [1, 0, 0], -0.5)) - 4) < 1e-6)
  assert.equal(sectionSegments(CUBE, FACES, [0, 0, 1], -2).length, 0)
})

test('a million triangles (timing printed, not asserted)', () => {
  const n = 708 // (n-1)² × 2 ≈ 1 M triangles on a wavy sheet
  const pos = new Float32Array(n * n * 3)
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) pos.set([i, j, Math.sin(i / 20) * 5], (i * n + j) * 3)
  const idx = new Uint32Array((n - 1) * (n - 1) * 6)
  let k = 0
  for (let i = 0; i < n - 1; i++)
    for (let j = 0; j < n - 1; j++) {
      const a = i * n + j
      idx.set([a, a + 1, a + n, a + 1, a + n + 1, a + n], k)
      k += 6
    }
  const t0 = performance.now()
  const s = sectionSegments(pos, idx, [0, 1, 0], -300.5)
  console.log(`section of ${idx.length / 3} triangles: ${(performance.now() - t0).toFixed(1)} ms, ${s.length / 6} segments`)
  assert.ok(s.length > 0)
})
