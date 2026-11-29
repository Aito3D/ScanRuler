// SPDX-License-Identifier: AGPL-3.0-only
// Measuring between what was picked: points on the scan or the model, and the
// model's own faces and edges as its STEP gives them (planes, cylinders,
// spheres, circles, lines), read exactly rather than from the tessellation.
// Pure, so it runs without a browser.

export type Vec = [number, number, number]

/** A picked thing, in the model's frame. */
export type Geo =
  | { kind: 'point'; p: Vec }
  | { kind: 'plane'; p: Vec; n: Vec }
  /** `p` lies on the axis, halfway along the face. */
  | { kind: 'cylinder'; p: Vec; axis: Vec; r: number }
  | { kind: 'sphere'; p: Vec; r: number }
  /** A full circle, or an arc of one. */
  | { kind: 'circle'; p: Vec; axis: Vec; r: number; full: boolean }
  | { kind: 'line'; a: Vec; b: Vec }

export type Reading =
  | { kind: 'diameter' | 'radius' | 'length' | 'distance'; value: number }
  | { kind: 'angle'; deg: number }
  | { kind: 'delta'; d: Vec }
  | { kind: 'point'; p: Vec }
  | { kind: 'normal'; n: Vec }

/** What to draw for a reading: a segment between two places. */
export interface Measured {
  readings: Reading[]
  from?: Vec
  to?: Vec
}

/** Two directions this close (degrees) are taken as parallel. */
export const PARALLEL_DEG = 0.5

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: Vec) => Math.hypot(a[0], a[1], a[2])
const unit = (a: Vec): Vec => mul(a, 1 / (len(a) || 1))
const deg = (rad: number) => (rad * 180) / Math.PI
/** The angle between two directions taken without their sense, 0 to 90°. */
const lineAngle = (u: Vec, v: Vec) => deg(Math.acos(Math.min(1, Math.abs(dot(unit(u), unit(v))))))

/** The angle at `b` between `a` and `c`, 0 to 180°. */
export function angleAt(a: Vec, b: Vec, c: Vec): number {
  const u = unit(sub(a, b))
  const v = unit(sub(c, b))
  return deg(Math.acos(Math.max(-1, Math.min(1, dot(u, v)))))
}

type Kind = 'P' | 'L' | 'S'
/** Each pick as a point, a line or a plane: a circle and a sphere by their centre, a cylinder by its axis. */
function asBasic(g: Geo): { kind: Kind; p: Vec; d: Vec } {
  switch (g.kind) {
    case 'point':
    case 'sphere':
    case 'circle':
      return { kind: 'P', p: g.p, d: [0, 0, 0] }
    case 'line':
      return { kind: 'L', p: mul(add(g.a, g.b), 0.5), d: unit(sub(g.b, g.a)) }
    case 'cylinder':
      return { kind: 'L', p: g.p, d: unit(g.axis) }
    case 'plane':
      return { kind: 'S', p: g.p, d: unit(g.n) }
  }
}

/** The foot of `p` on the line through `o` along unit `d`. */
const footOnLine = (p: Vec, o: Vec, d: Vec): Vec => add(o, mul(d, dot(sub(p, o), d)))
/** The foot of `p` on the plane through `o` of unit normal `n`. */
const footOnPlane = (p: Vec, o: Vec, n: Vec): Vec => sub(p, mul(n, dot(sub(p, o), n)))

/** What one pick reads on its own. */
export function readOne(g: Geo): Measured {
  switch (g.kind) {
    case 'point':
      return { readings: [{ kind: 'point', p: g.p }] }
    case 'circle':
      return { readings: [g.full ? { kind: 'diameter', value: 2 * g.r } : { kind: 'radius', value: g.r }, { kind: 'point', p: g.p }] }
    case 'cylinder':
    case 'sphere':
      return { readings: [{ kind: 'diameter', value: 2 * g.r }, { kind: 'point', p: g.p }] }
    case 'line':
      return { readings: [{ kind: 'length', value: len(sub(g.b, g.a)) }], from: g.a, to: g.b }
    case 'plane':
      return { readings: [{ kind: 'normal', n: unit(g.n) }] }
  }
}

/** What two picks read together: their distance, or their angle (and the distance when they are parallel). */
export function relate(ga: Geo, gb: Geo): Measured {
  // Ordered so the first is the simpler: a point before a line before a plane.
  const order = { P: 0, L: 1, S: 2 }
  let a = asBasic(ga)
  let b = asBasic(gb)
  if (order[a.kind] > order[b.kind]) [a, b] = [b, a]
  if (a.kind === 'P' && b.kind === 'P') {
    const d = sub(b.p, a.p)
    return { readings: [{ kind: 'distance', value: len(d) }, { kind: 'delta', d: d.map(Math.abs) as Vec }], from: a.p, to: b.p }
  }
  if (a.kind === 'P') {
    const foot = b.kind === 'L' ? footOnLine(a.p, b.p, b.d) : footOnPlane(a.p, b.p, b.d)
    return { readings: [{ kind: 'distance', value: len(sub(foot, a.p)) }], from: a.p, to: foot }
  }
  // Lines and planes: by their angle; parallel ones by the distance between them.
  // A line against a plane is parallel when it lies square to the plane's normal.
  const between = a.kind === 'L' && b.kind === 'S' ? 90 - lineAngle(a.d, b.d) : lineAngle(a.d, b.d)
  const parallel = between < PARALLEL_DEG
  if (parallel) {
    const foot = b.kind === 'L' ? footOnLine(a.p, b.p, b.d) : footOnPlane(a.p, b.p, b.d)
    return { readings: [{ kind: 'distance', value: len(sub(foot, a.p)) }, { kind: 'angle', deg: between }], from: a.p, to: foot }
  }
  if (a.kind === 'L' && b.kind === 'L') {
    // Skew lines: their common perpendicular, the shortest segment between them.
    const n = cross(a.d, b.d)
    const w = sub(b.p, a.p)
    const nn = dot(n, n)
    const s = dot(cross(w, b.d), n) / nn
    const t = dot(cross(w, a.d), n) / nn
    const pa = add(a.p, mul(a.d, s))
    const pb = add(b.p, mul(b.d, t))
    return { readings: [{ kind: 'angle', deg: between }, { kind: 'distance', value: len(sub(pb, pa)) }], from: pa, to: pb }
  }
  return { readings: [{ kind: 'angle', deg: between }] }
}
