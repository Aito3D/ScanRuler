// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { round3, round4, roundTo } from '../src/core/round'

describe('round', () => {
  it('keeps the asked decimals', () => {
    expect(roundTo(1.23456, 2)).toBe(1.23)
    expect(roundTo(1.23456, 0)).toBe(1)
    expect(round3(Math.PI)).toBe(3.142)
    expect(round4(Math.PI)).toBe(3.1416)
  })

  it('rounds halves up, as Math.round does', () => {
    expect(roundTo(2.5, 0)).toBe(3)
    expect(roundTo(-2.5, 0)).toBe(-2)
    expect(round3(0.0005)).toBe(0.001)
  })

  it('takes negative places to tens', () => {
    expect(roundTo(1234, -2)).toBe(1200)
  })

  it('passes NaN through', () => {
    expect(round3(Number.NaN)).toBeNaN()
  })
})
