// SPDX-License-Identifier: AGPL-3.0-only
// An arc that comes out of the solve with a negative radius keeps its ends:
// the radius made positive turns its angles half a turn.
import { describe, expect, it } from 'vitest'
import { solveSketch } from '../core/solver'
import { addConstraint, addEntity, anchorPoint, emptySketch, type SketchArc, type SketchLine } from '../core/sketch'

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
  it('hand a negative sweep’s ends over to the relations that hold them', () => {
    const sketch = emptySketch()
    const arc = addEntity(sketch, { kind: 'arc', c: [0, 0], r: 5, start: 0, sweep: -Math.PI / 2 })
    const line = addEntity(sketch, { kind: 'line', a: [5, 0], b: [15, 0] })
    addConstraint(sketch, { kind: 'coincident', p: { entity: arc, at: 'a' }, q: { entity: line, at: 'a' } })
    for (let pass = 0; pass < 2; pass++) {
      const report = solveSketch(sketch)
      expect(report.ok).toBe(true)
      const l = sketch.entities.find((e) => e.id === line) as SketchLine
      expect(l.a[0]).toBeCloseTo(5, 6)
      expect(l.a[1]).toBeCloseTo(0, 6)
      expect(l.b[0]).toBeCloseTo(15, 6)
      expect(l.b[1]).toBeCloseTo(0, 6)
      const a = sketch.entities.find((e) => e.id === arc) as SketchArc
      expect(a.sweep).toBeGreaterThan(0)
    }
    const c = sketch.constraints[0]
    expect(c.kind === 'coincident' && c.p.at).toBe('b')
  })
})
