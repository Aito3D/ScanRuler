// SPDX-License-Identifier: AGPL-3.0-only
// Which way each face's loops run in a STEP file, read as a reader that
// takes them at their word reads them — Parasolid's way (Onshape,
// SolidWorks), not OCCT's or meshstep's, which mend a loop that runs the
// wrong way. A face's loops, unrolled onto its surface's own (u, v), must
// go anticlockwise about the face's outward normal: their signed area
// there, times the face's sense, positive. A negative one names the rest
// of the surface instead — three quarters of a ring for a fillet's round.

import { loopArea, stepEntities, type Ref } from './kernelStep'

/** One face of the file, in its shell's order: its id, its surface's type,
 *  and whether its loops run the right way — null for a surface or an edge
 *  curve this reading does not unroll. */
export interface FaceLoops {
  id: number
  surface: string
  ok: boolean | null
}

/** What a reading of a file's loops comes to: how many faces were read,
 *  of how many, those whose loops run the wrong way, and the faces not
 *  read, counted by their surface's type as the file names it — a plane,
 *  a cylinder, a cone or a torus is read, unless an edge of it is a curve
 *  this reading does not follow; a B-spline, a sphere or a swept surface
 *  never is. */
export interface LoopSummary {
  read: number
  of: number
  wrong: { id: number; surface: string }[]
  unread: Record<string, number>
}

/** The faces' loops summed up — see LoopSummary. */
export function loopSummary(faces: readonly FaceLoops[]): LoopSummary {
  const unread: Record<string, number> = {}
  for (const f of faces) if (f.ok === null) unread[f.surface] = (unread[f.surface] ?? 0) + 1
  return { read: faces.filter((f) => f.ok !== null).length, of: faces.length, wrong: faces.filter((f) => f.ok === false).map((f) => ({ id: f.id, surface: f.surface })), unread }
}

/** Every face of every shell in a STEP file, and whether its loops run the
 *  right way round. */
export function faceLoops(step: string): FaceLoops[] {
  const file = stepEntities(step)
  /** A surface's type as the file names it — for a complex one, its most
   *  telling part: a rational B-spline surface's RATIONAL_B_SPLINE_SURFACE. */
  const typeOf = (r: Ref): string => {
    const e = file.get(r)
    if (e.type !== 'COMPLEX') return e.type
    const names = [...file.raw(r.ref).matchAll(/([A-Z][A-Z_0-9]*)\s*\(/g)].map((m) => m[1])
    return names.find((n) => n.startsWith('RATIONAL_')) ?? names.find((n) => n.endsWith('_WITH_KNOTS')) ?? names.find((n) => n.endsWith('_SURFACE') && n !== 'BOUNDED_SURFACE') ?? 'COMPLEX'
  }
  const out: FaceLoops[] = []
  for (const id of file.ids) {
    if (!/^(CLOSED|OPEN)_SHELL/.test(file.raw(id))) continue
    for (const faceRef of file.get(id).args[1] as Ref[]) {
      const [, bounds, surfaceRef, sameSense] = file.get(faceRef).args
      const area = loopArea(file, bounds as Ref[], file.get(surfaceRef))
      out.push({ id: faceRef.ref, surface: typeOf(surfaceRef as Ref), ok: area === null ? null : area * (sameSense ? 1 : -1) > 0 })
    }
  }
  return out
}
