// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { StepWriter, direction, esc, num, placement, point, vec } from '../src/core/stepWriter'

describe('num', () => {
  it('always writes a decimal point', () => {
    expect(num(1)).toBe('1.')
    expect(num(100)).toBe('100.')
    expect(num(-2.5)).toBe('-2.5')
    expect(num(123.456)).toBe('123.456')
  })

  it('writes zero for -0, NaN and infinities', () => {
    expect(num(-0)).toBe('0.')
    expect(num(0)).toBe('0.')
    expect(num(Number.NaN)).toBe('0.')
    expect(num(Number.POSITIVE_INFINITY)).toBe('0.')
  })

  it('uppercases the exponent and keeps the mantissa a real', () => {
    expect(num(1e20)).toBe('1.E+20')
    expect(num(1.5e-7)).toBe('1.5E-7')
    expect(num(-2.25e-9)).toBe('-2.25E-9')
  })

  it('keeps twelve significant digits', () => {
    expect(num(1 / 3)).toBe('0.333333333333')
  })
})

describe('vec and esc', () => {
  it('joins three reals', () => {
    expect(vec([0, 1, -0.5])).toBe('0.,1.,-0.5')
  })

  it('doubles quotes and backslashes, replaces non-ASCII', () => {
    expect(esc("it's")).toBe("it''s")
    expect(esc('a\\b')).toBe('a\\\\b')
    expect(esc('Ø 12 é')).toBe('? 12 ?')
    expect(esc('')).toBe('')
  })
})

describe('StepWriter', () => {
  it('numbers its entities from 1', () => {
    const w = new StepWriter()
    expect(point(w, [1, 2, 3])).toBe(1)
    expect(direction(w, [0, 0, 1])).toBe(2)
    expect(w.lines).toEqual(["#1=CARTESIAN_POINT('',(1.,2.,3.));", "#2=DIRECTION('',(0.,0.,1.));"])
  })

  it('hangs a placement on its point and two directions', () => {
    const w = new StepWriter()
    const id = placement(w, [0, 0, 5], [0, 0, 1], [1, 0, 0])
    expect(id).toBe(4)
    expect(w.lines).toHaveLength(4)
    expect(w.lines[3]).toBe("#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);")
  })
})
