// SPDX-License-Identifier: AGPL-3.0-only
// What deleting a feature would orphan: a fillet on edges a cut made depends
// on the cut, though it names only the body.
import { describe, expect, it } from 'vitest'
import { dependentsOf, type Feature } from '../core/features'

describe('dependentsOf', () => {
  const features = [
    { id: 1, kind: 'sketch', name: 'Sketch 1', plane: { kind: 'datum', plane: 'xy' }, sketch: { entities: [], constraints: [], nextId: 1 }, visible: true },
    { id: 2, kind: 'extrude', name: 'Block', sketchId: 1, regions: ['r1'], extent: { kind: 'distance', from: 0, to: 10 }, op: 'new', visible: true },
    { id: 3, kind: 'extrude', name: 'Cut', sketchId: 1, regions: ['r2'], extent: { kind: 'distance', from: 0, to: 5 }, op: 'cut', target: 2, visible: true },
    {
      id: 4, kind: 'fillet', name: 'Fillet 1', body: 2, radius: 1, visible: true,
      edges: [{ kind: 'line', mid: [5, 5, 5], dir: [0, 0, 1], length: 5, faces: [], origin: 3 }],
    },
  ] as unknown as Feature[]

  it('counts a feature picking edges the removed one made', () => {
    expect(dependentsOf(3, features).map((f) => f.id)).toEqual([4])
  })

  it('still counts features on a body it made', () => {
    expect(dependentsOf(2, features).map((f) => f.id)).toEqual([3, 4])
  })
})
