// SPDX-License-Identifier: AGPL-3.0-only
// The walk toward the seed of a region parted along the axis is judged on a
// sample once a part holds more than FIT_SUBSAMPLE points, and only the cut
// the sample passes is fitted on all of them. A sample cap far below the
// drafted step's region takes that path, and the answer is the one the
// whole walk gives (cylinderStepped.test.ts).

import { describe, expect, it, vi } from 'vitest'
import { buildMeshGraph } from '../src/core/geometry/buildGraph'
import { fitCylinderFromSeed } from '../src/core/fit/fitCylinderFromSeed'
import { steppedBore } from './guideMeshes'

vi.mock('../src/core/fit/regionGrow', async (original) => ({ ...(await original<object>()), FIT_SUBSAMPLE: 500 }))

describe('a parted region walked on a sample', () => {
  it('gives the same narrow part and the same second as the full walk', () => {
    const g = buildMeshGraph({ kind: 'soup', positions: steppedBore({ r1: 4.5, l1: 9, r2: 4.95, l2: 16, noise: 0.08, taper: 1.2 }) })
    let seed = 0
    let bestD = Infinity
    for (let v = 0; v < g.vertexCount; v++) {
      const d = (g.positions[v * 3] - 4.5) ** 2 + g.positions[v * 3 + 1] ** 2 + (g.positions[v * 3 + 2] + 3) ** 2
      if (d < bestD) [bestD, seed] = [d, v]
    }
    const out = fitCylinderFromSeed(g, [seed], { method: 'gaussian', sigma: 3 })
    expect(out.told?.note).toMatch(/Parted/)
    // What the full walk gives on this bore, to the last digits read.
    expect(out.radius).toBeCloseTo(4.500374, 5)
    expect(out.length).toBeCloseTo(8.758866, 5)
    expect(out.told!.second!.radius).toBeCloseTo(4.944875, 5)
    expect(out.told!.second!.share).toBeCloseTo(0.653556, 5)
  })
})
