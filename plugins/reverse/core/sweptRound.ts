// SPDX-License-Identifier: AGPL-3.0-only
// The cross-section of a round built as a swept tool (build.ts
// roundSwept): what lies between two faces meeting at a corner and the arc
// tangent to both, in the plane square to the edge.

import type { Vec3 } from '../../../src/core/types'
import { add, addScaled, dot, normalize, scale } from '../../../src/core/vec'
import type { LoopPiece } from './kernelTypes'

/** The share of the radius the section runs past the two faces. */
const PAST = 0.01

/**
 * The closed loop of a corner round's tool at `corner`, a point of the
 * edge, between faces of outward unit normals `n1` and `n2`: the arc of
 * `radius` tangent to both and the corner's side of it. On a convex corner
 * that is the material a cut takes off, on a concave one the fill a join
 * adds. The straight sides run a hair past the faces — out of the body on a
 * convex corner, into it on a concave one — so the tool shares no face with
 * the body along the edge and only its arc is left in the result — by a
 * share of `pastOf`, the radius itself unless another is given (the tool
 * between two sections of different radii takes one for both). Null
 * where the faces lie too near one plane for an arc to stand between them.
 */
export function cornerSection(corner: Vec3, n1: Vec3, n2: Vec3, radius: number, concave: boolean, pastOf = radius): LoopPiece[] | null {
  const c = dot(n1, n2)
  const bisector = normalize(add(n1, n2))
  if (Math.abs(c) > 0.999 || !bisector) return null
  const s = concave ? 1 : -1
  const centre = addScaled(corner, add(n1, n2), (s * radius) / (1 + c))
  const t1 = addScaled(centre, n1, -s * radius)
  const t2 = addScaled(centre, n2, -s * radius)
  const mid = addScaled(centre, bisector, -s * radius)
  const past = -s * PAST * pastOf
  const p1 = addScaled(t1, n1, past)
  const p2 = addScaled(t2, n2, past)
  const q = add(corner, scale(add(n1, n2), past))
  return [
    { kind: 'line', a: t1, b: p1 },
    { kind: 'line', a: p1, b: q },
    { kind: 'line', a: q, b: p2 },
    { kind: 'line', a: p2, b: t2 },
    { kind: 'arc', a: t2, m: mid, b: t1 },
  ]
}
