// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { formatCurvature, imageSourceRuns, sheetComb } from '../src/app/curvatureCombs'
import type { CurvatureReading } from '../src/core/flat/curvature'
import type { FlatFit } from '../src/core/flat/types'

const reading = (r: Partial<CurvatureReading>): CurvatureReading =>
  ({ kappa: 0, radius: null, convex: 0, exact: true, at: [0, 0], distance: 0, ...r }) as CurvatureReading

const circle = (radius: number): FlatFit => ({ kind: 'circle', center: [0, 0], radius, sigma: 0, usedPoints: 0 }) as FlatFit

describe('formatCurvature', () => {
  it('says straight without a radius', () => {
    expect(formatCurvature(reading({ radius: null, convex: 1 }), 'mm')).toBe('straight')
  })

  it('writes the radius in the display units, with its side', () => {
    expect(formatCurvature(reading({ radius: 4.82, convex: 1 }), 'mm')).toBe('R 4.82 mm, convex')
    expect(formatCurvature(reading({ radius: 25.4, convex: -1 }), 'in')).toBe('R 1.000 in, concave')
    expect(formatCurvature(reading({ radius: 2, convex: 0 }), 'mm')).toBe('R 2.00 mm')
  })

  it('marks a smoothed reading', () => {
    expect(formatCurvature(reading({ radius: 3, convex: 1, exact: false }), 'mm')).toBe('R 3.00 mm, convex (smoothed)')
  })
})

describe('sheetComb', () => {
  it('reads a circle exactly and takes the reach from it when there are no edges', () => {
    const comb = sheetComb([], [circle(10)], 0.8, 1)
    expect(comb.source).toEqual([])
    expect(comb.elements).toHaveLength(1)
    const run = comb.elements[0]
    for (const k of run.kappa) expect(k).toBeCloseTo(0.1, 6)
    // The circle's 20 x 20 box: diagonal 20√2. Its curvature 1/10 is under
    // the floor 4/diagonal, so the floor is the reference curvature and the
    // reach is 5 % of the diagonal. The run's points are float32, hence
    // three decimals.
    const d = 20 * Math.SQRT2
    const reach = 0.05 * d
    expect(comb.reach.perCurvature).toBeCloseTo(reach / (4 / d), 3)
    expect(comb.reach.cap).toBeCloseTo(2.5 * reach, 3)
  })

  it('scales the reach', () => {
    const one = sheetComb([], [circle(10)], 0.8, 1)
    const two = sheetComb([], [circle(10)], 0.8, 2)
    expect(two.reach.perCurvature).toBeCloseTo(2 * one.reach.perCurvature, 9)
    expect(two.reach.cap).toBeCloseTo(2 * one.reach.cap, 9)
  })

  it('takes the reach from the edges when there are some', () => {
    const edges = sheetComb([], [circle(100)], 0.8, 1).elements
    const comb = sheetComb(edges, [circle(10)], 0.8, 1)
    expect(comb.source).toBe(edges)
    expect(comb.reach).toEqual(sheetComb([], [circle(100)], 0.8, 1).reach)
  })

  it('skips a degenerate circle', () => {
    expect(sheetComb([], [circle(0)], 0.8, 1).elements).toEqual([])
  })
})

describe('imageSourceRuns', () => {
  it('keeps the runs for the same chains, scale and window', () => {
    const pts: number[] = []
    for (let i = 0; i <= 200; i++) {
      const t = (i / 200) * Math.PI
      pts.push(50 + 40 * Math.cos(t), 50 + 40 * Math.sin(t))
    }
    const chains = { points: new Float32Array(pts), offsets: new Uint32Array([0, pts.length / 2]) }
    const a = imageSourceRuns(chains, { x: 0.1, y: 0.1 }, 1)
    expect(imageSourceRuns(chains, { x: 0.1, y: 0.1 }, 1)).toBe(a)
    expect(imageSourceRuns(chains, { x: 0.2, y: 0.2 }, 1)).not.toBe(a)
  })
})
