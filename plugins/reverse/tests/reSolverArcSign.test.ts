// SPDX-License-Identifier: AGPL-3.0-only
// An arc that comes out of the solve with a negative radius keeps its ends:
// the radius made positive turns its angles half a turn.
import { describe, expect, it } from 'vitest'
import { solveSketch } from '../core/solver'
import { addEntity, anchorPoint, emptySketch, type SketchArc } from '../core/sketch'

describe('the solve’s arcs', () => {
  it('keep their ends when the radius comes out negative', () => {
    const sketch = emptySketch()
    const id = addEntity(sketch, { kind: 'arc', c: [10, 0], r: -5, start: 0, sweep: Math.PI / 2 })
    const before = sketch.entities[0]
    const a = anchorPoint(before, 'a')
    const b = anchorPoint(before, 'b')
    solveSketch(sketch)
    const arc = sketch.entities.find((e) => e.id === id) as SketchArc
    expect(arc.r).toBeCloseTo(5, 9)
    const a2 = anchorPoint(arc, 'a')
    const b2 = anchorPoint(arc, 'b')
    expect(a2[0]).toBeCloseTo(a[0], 9)
    expect(a2[1]).toBeCloseTo(a[1], 9)
    expect(b2[0]).toBeCloseTo(b[0], 9)
    expect(b2[1]).toBeCloseTo(b[1], 9)
  })
})
