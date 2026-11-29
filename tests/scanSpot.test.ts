// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { buildMeshGraph } from '../src/core/geometry/buildGraph'
import { scanSpot } from '../src/core/geometry/nearest'

describe('scanSpot', () => {
  it('passes over a stray vertex no triangle uses, nearest or not', () => {
    // One triangle, and vertex 3 lying right at the point asked for.
    const g = buildMeshGraph({ kind: 'indexed', positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 7, 4, 1]), indices: new Uint32Array([0, 1, 2]) })
    const spot = scanSpot(g, { point: [7, 4, 1] })
    expect(spot.vertex).toBe(1)
    expect(spot.distance).toBeCloseTo(Math.hypot(3, 4, 1), 9)
    expect([...spot.triangle].sort()).toEqual([0, 1, 2])
  })
})
