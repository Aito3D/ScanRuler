// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { closestBetweenLines } from '../src/core/vec'

describe('closestBetweenLines', () => {
  it('meets skew lines at right angles', () => {
    const r = closestBetweenLines([0, 0, 0], [1, 0, 0], [3, -2, 4], [0, 1, 0])
    expect(r.t1).toBeCloseTo(3, 12)
    expect(r.t2).toBeCloseTo(2, 12)
    expect(r.a).toEqual([3, 0, 0])
    expect(r.b).toEqual([3, 0, 4])
  })

  it('stays exact for lines a micro-radian off parallel', () => {
    // The second line, 0.37 to the side and 1 above, crosses under the first
    // 0.37 / tan(a) back from x = 5; 1 − (d1·d2)² put it 33 mm out of 370 m.
    const a = 1e-6
    const r = closestBetweenLines([0, 0, 0], [1, 0, 0], [5, 0.37, 1], [Math.cos(a), Math.sin(a), 0])
    const t1 = 5 - 0.37 / Math.tan(a)
    expect(Math.abs(r.t1 - t1)).toBeLessThan(1e-3)
    expect(Math.abs(r.a[0] - r.b[0])).toBeLessThan(1e-3)
    expect(Math.abs(r.a[1] - r.b[1])).toBeLessThan(1e-3)
  })
})
