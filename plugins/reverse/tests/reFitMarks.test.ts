// SPDX-License-Identifier: AGPL-3.0-only
// The numbers marked fitted this session: read without being changed — the
// panel reads them while it draws — and forgotten with the feature they
// were fitted on, so an id the undo hands on starts with none.

import { beforeEach, describe, expect, it } from 'vitest'
import { fittedOf, markFitted, marks } from '../app/reFitMarks'
import type { Feature } from '../core/features'
import { useReverse } from '../state/reStore'

const fillet = (id: number, radius: number) => ({ id, kind: 'fillet', name: `Fillet ${id}`, body: 1, edges: [], radius, visible: true }) as unknown as Feature
const reading = (value: number) => ({ value, sigma: 0.01, nominal: value, off: 0, sigmas: 1, points: 50 })

beforeEach(() => {
  marks.clear()
  useReverse.setState({ features: [fillet(5, 2)], rolledBack: [] })
})

describe('the fitted marks', () => {
  it('leaves a number set by hand out without forgetting it, so the undo that brings the number back brings the mark', () => {
    markFitted(5, { radius: reading(2) })
    expect(fittedOf(5, fillet(5, 3))).toBeNull()
    expect(marks.get(5)).toHaveProperty('radius')
    expect(fittedOf(5, fillet(5, 2))?.radius.value).toBe(2)
  })

  it('forgets the marks of a feature gone from the list, under the bar it stays', () => {
    markFitted(5, { radius: reading(2) })
    useReverse.setState({ features: [], rolledBack: [fillet(5, 2)] })
    expect(fittedOf(5, fillet(5, 2))).not.toBeNull()
    useReverse.setState({ rolledBack: [] })
    expect(marks.has(5)).toBe(false)
    // The next feature given id 5, by chance with the same number, is not fitted.
    useReverse.setState({ features: [fillet(5, 2)] })
    expect(fittedOf(5, fillet(5, 2))).toBeNull()
  })
})
