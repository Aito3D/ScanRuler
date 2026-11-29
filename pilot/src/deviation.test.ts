// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/deviation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { change, histogram, hotspots } from './deviation.ts'

test('histogram counts readings, skips NaN, clamps the ends', () => {
  const h = histogram(new Float32Array([-5, -0.05, 0, 0.05, 0.6, NaN]), 1, 0.1, 4)
  assert.equal(h.total, 5)
  assert.equal(h.within, 3)
  assert.deepEqual(h.bins, [1, 1, 2, 1])
})

test('hotspots gather nearby out-of-tolerance vertices, worst first', () => {
  // Two places: around x=0 (worst 0.9) and around x=100 (worst -0.5); one vertex in tolerance.
  const pos = [0, 0, 0, 1, 0, 0, 100, 0, 0, 101, 0, 0, 50, 0, 0]
  const d = new Float32Array([0.9, 0.4, -0.5, 0.3, 0.01])
  const h = hotspots(d, pos, 0.2, 5)
  assert.equal(h.length, 2)
  assert.deepEqual(h[0], { point: [0, 0, 0], d: d[0], count: 2 })
  assert.deepEqual(h[1], { point: [100, 0, 0], d: d[2], count: 2 })
})

test('change is |d| − |ref|', () => {
  const c = change(new Float32Array([0.1, -0.5, NaN]), new Float32Array([-0.3, 0.2, 0]))
  assert.ok(Math.abs(c[0] + 0.2) < 1e-6 && Math.abs(c[1] - 0.3) < 1e-6 && Number.isNaN(c[2]))
})

test('cost prices each kind of token per million', async () => {
  const { costOf } = await import('./server.ts')
  const c = costOf({ input_tokens: 1e6, output_tokens: 2e6, cache_read_input_tokens: 4e6, cache_creation_input_tokens: 1e6 }, { input: 3, output: 10, cacheRead: 0.5, cacheWrite: 4 })
  assert.equal(c, 3 + 20 + 2 + 4)
})
