// SPDX-License-Identifier: AGPL-3.0-only
// The sections of a round rolled along a chain of edges between any two
// faces: at each station the ball of the radius there, touching both faces,
// found by Newton on its centre in the plane square to the chain, and the
// section between its arc and the corner. Lofted, they make the tool a
// round is cut from a convex corner with or joined to a concave one with
// (kernel.ts rollingBallTool; build.ts roundSwept, where neither exact sweep
// fits). The ball bites a micron into each face, so the tool crosses them
// instead of touching: a boolean on tangent faces leaves the shell open.

import type { Vec3 } from '../../../src/core/types'
import { add, addScaled, cross, dot, len, normalize, scale, sub } from '../../../src/core/vec'
import { parseHistory, vec, xyz } from './kernelMath'
import { HASH_BOUND } from './kernelOps'
import type { LoopPiece, Profile } from './kernelTypes'
import type { OcctLike } from './occtTypes'

/** How far the ball bites into each face, mm. */
const BITE = 1e-6
/** How far the section's sides run past the faces, mm, at most; half the radius where that is less. */
const LID = 0.2
/** The share of the chain the tool runs on past an end that meets a wall, to be trimmed on the wall. */
const OVERRUN = 0.06
/** The share of its radius the ball bites into the faces at a run-out's last section: deep enough that
 *  the tool's end crosses the faces at a clear angle — ended where it only touched them, the boolean fails. */
const RUN_OUT_BITE = 0.3
/** The sections a run-out's fade takes. */
const FADE_STATIONS = 16
/** Two points this near are one end, mm. */
const SAME = 1e-4

/** An edge of the chain (by hash) and its radius along it: [t, r] from its
 *  first end (t 0) to its other (t 1), t rising. A radius of 0 is where the
 *  round has run out: it fades towards it and stops short. */
export interface BallEdge {
  edge: number
  law: readonly (readonly [number, number])[]
}

/** A plane at an end of the chain the tool is kept on the normal's side of. */
export interface BallEnd {
  origin: Vec3
  normal: Vec3
}

export interface RollingBall {
  profiles: Profile[]
  /** Inside every section, at the middle of the chain: which way the loft winds. */
  inside: Vec3
  ends: BallEnd[]
  /** How far from an end its trim has to reach. */
  reach: number
}

interface Piece {
  edge: number
  handle: number
  first: number
  last: number
  rev: boolean
  length: number
  faces: [number, number]
  law: readonly (readonly [number, number])[]
}

function solve3(rows: [Vec3, Vec3, Vec3], rhs: Vec3): Vec3 | null {
  const det = dot(rows[0], cross(rows[1], rows[2]))
  if (Math.abs(det) < 1e-12) return null
  const cols = (i: number): Vec3 => [rows[0][i], rows[1][i], rows[2][i]]
  const [a, b, c] = [cols(0), cols(1), cols(2)]
  return [dot(rhs, cross(b, c)) / det, dot(a, cross(rhs, c)) / det, dot(a, cross(b, rhs)) / det]
}

/** r at t along a law of [t, r] points, straight between them. */
function radiusAt(law: readonly (readonly [number, number])[], t: number): number {
  if (t <= law[0][0]) return law[0][1]
  for (let i = 1; i < law.length; i++) {
    const [t0, r0] = law[i - 1]
    const [t1, r1] = law[i]
    if (t <= t1) return t1 > t0 ? r0 + ((t - t0) / (t1 - t0)) * (r1 - r0) : r1
  }
  return law[law.length - 1][1]
}

/**
 * The sections of the round along `chain` on `solid`, `concave` where the
 * round fills the corner. The edges come in any order and either way
 * round; they must make one open run, end to end. Where the radius falls
 * to 0, the round stops where it has fallen to `endShare` of the radius the
 * fall began at, the ball biting ever deeper into the faces over the fall.
 * Throws, saying why, where the edges do not make one run, where the round
 * runs out and starts again, or where no ball touches both faces.
 */
export function rollingBall(occt: OcctLike, solid: number, chain: readonly BallEdge[], concave: boolean, stations: number, endShare = 0.3): RollingBall {
  const o = occt
  const facesOf = parseHistory(o.edgeToFaceMap(solid, HASH_BOUND))
  const edgeHandles = o.getSubShapes(solid, 'edge')
  const faceHandles = o.getSubShapes(solid, 'face')
  try {
    const edgeAt = new Map<number, number>()
    for (const h of edgeHandles) if (!edgeAt.has(o.hashCode(h, HASH_BOUND))) edgeAt.set(o.hashCode(h, HASH_BOUND), h)
    const faceAt = new Map<number, number>()
    for (const h of faceHandles) if (!faceAt.has(o.hashCode(h, HASH_BOUND))) faceAt.set(o.hashCode(h, HASH_BOUND), h)
    const pointOn = (h: number, t: number): Vec3 => vec(o.curvePointAtParam(h, t))
    const endsOf = (h: number): [Vec3, Vec3] => {
      const { first, last } = o.curveParameters(h)
      return [pointOn(h, first), pointOn(h, last)]
    }
    const near = (a: Vec3, b: Vec3) => len(sub(a, b)) < SAME

    // The pieces put end to end, from the end no other piece meets.
    const loose = chain.map((c) => {
      const handle = edgeAt.get(c.edge)
      const faces = [...new Set(facesOf.get(c.edge) ?? [])]
      if (handle === undefined || faces.length !== 2) throw new Error('An edge of the round is not on the body between two faces.')
      return { ...c, handle, ends: endsOf(handle), faces: faces as [number, number] }
    })
    const meets = (p: Vec3, skip: number) => loose.some((x, i) => i !== skip && (near(x.ends[0], p) || near(x.ends[1], p)))
    let start = loose.findIndex((x, i) => !near(x.ends[0], x.ends[1]) && (!meets(x.ends[0], i) || !meets(x.ends[1], i)))
    if (start < 0) throw new Error('The edges of the round close on themselves: a round all the way round a loop is not rolled.')
    const ordered: Piece[] = []
    const used = new Set<number>()
    let at = meets(loose[start].ends[0], start) ? loose[start].ends[1] : loose[start].ends[0]
    while (start >= 0) {
      const x = loose[start]
      used.add(start)
      const rev = near(x.ends[1], at)
      const { first, last } = o.curveParameters(x.handle)
      // The arc length, from the polyline: fine enough to place stations by.
      let length = 0
      for (let i = 0, p = pointOn(x.handle, first); i < 32; i++) {
        const q = pointOn(x.handle, first + ((i + 1) / 32) * (last - first))
        length += len(sub(q, p))
        p = q
      }
      ordered.push({ edge: x.edge, handle: x.handle, first, last, rev, length, faces: x.faces, law: x.law })
      at = rev ? x.ends[0] : x.ends[1]
      start = loose.findIndex((y, i) => !used.has(i) && (near(y.ends[0], at) || near(y.ends[1], at)))
    }
    if (used.size !== loose.length) throw new Error('The edges of the round do not make one run end to end.')

    const faceHandle = (hash: number) => faceAt.get(hash)!
    const normal = (F: number, p: Vec3): Vec3 => {
      const { u, v } = o.uvFromPoint(F, xyz(p))
      return normalize(vec(o.surfaceNormal(F, u, v))) ?? [0, 0, 1]
    }
    const foot = (F: number, p: Vec3): Vec3 => vec(o.projectPointOnFace(F, xyz(p)))
    // Each piece's two faces as side A and side B: the one met before on that side, else the nearer way.
    const sides: [number, number][] = []
    for (const [i, p] of ordered.entries()) {
      if (i === 0) {
        sides.push([faceHandle(p.faces[0]), faceHandle(p.faces[1])])
        continue
      }
      const prev = ordered[i - 1]
      const [prevA, prevB] = sides[i - 1]
      const [f0, f1] = p.faces.map(faceHandle)
      const q = pointOn(prev.handle, prev.rev ? prev.first : prev.last)
      const keep = f0 === prevA || f1 === prevB || (f1 !== prevA && f0 !== prevB && dot(normal(prevA, q), normal(f0, q)) >= dot(normal(prevA, q), normal(f1, q)))
      sides.push(keep ? [faceHandle(p.faces[0]), faceHandle(p.faces[1])] : [faceHandle(p.faces[1]), faceHandle(p.faces[0])])
    }

    const total = ordered.reduce((s, p) => s + p.length, 0)
    // The radius along the whole chain, [share of it, r], from each edge's own.
    const law: [number, number][] = []
    let before = 0
    for (const p of ordered) {
      const own = p.rev ? [...p.law].reverse().map(([t, r]) => [1 - t, r] as const) : p.law
      for (const [t, r] of own) law.push([(before + t * p.length) / total, r])
      before += p.length
    }
    const firstUp = law.findIndex(([, r]) => r > 0)
    const lastUp = law.length - 1 - [...law].reverse().findIndex(([, r]) => r > 0)
    if (firstUp < 0) throw new Error('The round has no radius above zero.')
    if (law.slice(firstUp, lastUp + 1).some(([, r]) => !(r > 0))) throw new Error('The round runs out and starts again along its edges: give each stretch a fillet of its own.')
    // A run-out: from the last place at a radius to where the round stops, short of the 0.
    const fadeTo = (up: number, zero: number) => ({ from: law[up][0], to: law[up][0] + (law[zero][0] - law[up][0]) * (1 - endShare) })
    const fades = [firstUp > 0 ? fadeTo(firstUp, firstUp - 1) : null, lastUp < law.length - 1 ? fadeTo(lastUp, lastUp + 1) : null]
    const biteAt = (t: number) => {
      for (const f of fades) {
        if (!f || (t - f.from) * (f.to - f.from) <= 0) continue
        // Eased in and out with its first two derivatives at 0 (smootherstep): a bite that starts more
        // abruptly rings through the smooth loft and leaves islands of its skin on the faces before the fade.
        const x = Math.min(1, (t - f.from) / (f.to - f.from))
        return RUN_OUT_BITE * x * x * x * (10 - 15 * x + 6 * x * x)
      }
      return 0
    }
    /** Point, unit tangent, radius and faces at share t of the chain, carried on along the end's tangent past either end. */
    const along = (t: number) => {
      let s = Math.min(total, Math.max(0, t * total))
      let i = 0
      while (i < ordered.length - 1 && s > ordered[i].length) s -= ordered[i++].length
      const p = ordered[i]
      const u = Math.min(1, s / p.length)
      const par = p.rev ? p.last - u * (p.last - p.first) : p.first + u * (p.last - p.first)
      const T = scale(normalize(vec(o.curveTangent(p.handle, par))) ?? [1, 0, 0], p.rev ? -1 : 1)
      const beyond = t < 0 ? t * total : t > 1 ? (t - 1) * total : 0
      return { P: addScaled(pointOn(p.handle, par), T, beyond), T, r: radiusAt(law, Math.min(1, Math.max(0, t))), F: sides[i] }
    }

    // An end the edge meets a wall at: the wall's plane there, the tool kept on the side the chain runs into.
    const blendFaces = new Set(ordered.flatMap((p) => p.faces))
    const wallAt = (P: Vec3, into: Vec3): BallEnd | null => {
      let best: BallEnd | null = null
      let bestDot = 0
      for (const [hash, h] of edgeAt) {
        if (ordered.some((p) => p.edge === hash)) continue
        const [a, b] = endsOf(h)
        if (!near(a, P) && !near(b, P)) continue
        for (const f of facesOf.get(hash) ?? []) {
          if (blendFaces.has(f) || !faceAt.has(f)) continue
          const n = normal(faceHandle(f), foot(faceHandle(f), P))
          const d = dot(n, into)
          if (Math.abs(d) > bestDot) {
            bestDot = Math.abs(d)
            best = { origin: P, normal: d > 0 ? n : scale(n, -1) }
          }
        }
      }
      return best
    }
    const start0 = along(0)
    const end1 = along(1)
    // A run-out end meets no wall: the round stops short of it.
    const ends = [fades[0] ? null : wallAt(start0.P, start0.T), fades[1] ? null : wallAt(end1.P, scale(end1.T, -1))]
    const lo = fades[0] ? fades[0].to : ends[0] ? -OVERRUN : 0
    const hi = fades[1] ? fades[1].to : ends[1] ? 1 + OVERRUN : 1
    const s = concave ? 1 : -1
    // Evenly spaced, finely enough that each fade takes FADE_STATIONS: a fade sampled coarser, or the
    // spacing narrowed towards it, rings through the smooth loft and leaves islands of its skin on the faces.
    let count = stations
    for (const f of fades) if (f) count = Math.max(count, Math.ceil((FADE_STATIONS * (hi - lo)) / Math.abs(f.to - f.from)))
    const shares = Array.from({ length: count + 1 }, (_, i) => lo + ((hi - lo) * i) / count)
    const profiles: Profile[] = []
    let offset: Vec3 | null = null
    let inside: Vec3 = start0.P
    let rMax = 0
    for (const [i, t] of shares.entries()) {
      const { P, T, r, F } = along(t)
      if (!(r > 0)) throw new Error(`The round's radius is not above zero at (${P.map((v) => v.toFixed(3)).join(', ')}).`)
      rMax = Math.max(rMax, r)
      const [FA, FB] = F
      let c: Vec3
      if (!offset) {
        const nA = normal(FA, foot(FA, P))
        const nB = normal(FB, foot(FB, P))
        const k = 1 + dot(nA, nB)
        if (k < 1e-3) throw new Error(`The faces at (${P.map((v) => v.toFixed(3)).join(', ')}) meet too near tangent for a round between them.`)
        c = addScaled(P, add(nA, nB), (s * r) / k)
      } else c = add(P, offset)
      c = addScaled(c, T, dot(sub(P, c), T))
      let fA = P
      let fB = P
      let done = false
      for (let it = 0; it < 30 && !done; it++) {
        fA = foot(FA, c)
        fB = foot(FB, c)
        const nA = scale(normal(FA, fA), s)
        const nB = scale(normal(FB, fB), s)
        const reach = r - BITE - biteAt(t) * r
        const d = solve3([nA, nB, T], [reach - dot(sub(c, fA), nA), reach - dot(sub(c, fB), nB), 0])
        if (!d) break
        c = add(c, d)
        done = len(d) < 1e-9
      }
      if (!done) throw new Error(`No ball of R${+r.toFixed(4)} touches both faces at (${P.map((v) => v.toFixed(3)).join(', ')}).`)
      offset = sub(c, P)
      const uA = normalize(sub(fA, c))
      const uB = normalize(sub(fB, c))
      const bis = uA && uB && normalize(add(uA, uB))
      if (!uA || !uB || !bis) throw new Error(`The faces at (${P.map((v) => v.toFixed(3)).join(', ')}) meet too near tangent for a round between them.`)
      const h = Math.min(LID, 0.5 * r)
      const a = addScaled(c, uA, r)
      const b = addScaled(c, uB, r)
      const m = addScaled(c, bis, r)
      const la = addScaled(a, uA, h)
      const lb = addScaled(b, uB, h)
      const q = addScaled(P, bis, h)
      const outer: LoopPiece[] = [
        { kind: 'arc', a, m, b },
        { kind: 'line', a: b, b: lb },
        { kind: 'line', a: lb, b: q },
        { kind: 'line', a: q, b: la },
        { kind: 'line', a: la, b: a },
      ]
      profiles.push({ outer, holes: [] })
      // Halfway from the arc's middle to the corner: inside the section.
      if (i === Math.floor(shares.length / 2)) inside = addScaled(m, sub(P, m), 0.5)
    }
    return { profiles, inside, ends: ends.filter((e): e is BallEnd => e !== null), reach: 4 * rMax + OVERRUN * total }
  } finally {
    for (const h of edgeHandles) o.release(h)
    for (const h of faceHandles) o.release(h)
  }
}
