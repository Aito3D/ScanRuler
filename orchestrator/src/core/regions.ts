// SPDX-License-Identifier: AGPL-3.0-only
// The scan's regions as Eitri types them: upstream cuts the scan into flat regions and joins the strips of a round
// surface into runs; here a run is told a cone, a sphere or a torus from the fits upstream made of it, or freeform.
// Pure: the fits come in already made (the adapter asks for them).
import type { FeatureGraph, ScanRegion } from '../../../shared/src/journal.ts'
import { onCylinder, type CurvedRun, type ScanReadings } from './feature-graph.ts'

export type Fit = { kind: 'sphere' | 'cone' | 'torus'; sigma: number; radius: number } & Pick<ScanRegion, 'point' | 'axis' | 'minor' | 'halfAngleDeg'>

/** How far a fit may leave its points, mm: the band upstream's segmentation grows a region in. */
export const fitBand = (noise: number | null) => Math.max(3 * (noise ?? 0), 0.05)

const SIMPLEST_FIRST: Fit['kind'][] = ['sphere', 'cone', 'torus']

/** The fit to keep, or null: freeform. A fit holds within the band and under the part's diagonal (a shallow patch
 *  fits a huge sphere within noise); of those that hold, the simplest within a tenth of the lowest sigma. */
export function chooseKind(fits: Fit[], band: number, diagonal: number): Fit | null {
  const held = fits.filter((f) => f.sigma <= band && f.radius < diagonal)
  if (!held.length) return null
  const lowest = Math.min(...held.map((f) => f.sigma))
  return SIMPLEST_FIRST.flatMap((k) => held.filter((f) => f.kind === k && f.sigma <= 1.1 * lowest))[0] ?? null
}

type V = number[]
type Box = { min: V; max: V }
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const union = (a: Box, b: Box): Box => ({ min: a.min.map((v, k) => Math.min(v, b.min[k])), max: a.max.map((v, k) => Math.max(v, b.max[k])) })
/** Distance from p to the line through c along unit a. */
const toLine = (p: V, c: V, a: V) => {
  const d = p.map((v, k) => v - c[k])
  const h = dot(d, a)
  return Math.hypot(...d.map((v, k) => v - a[k] * h))
}

/** Whether two fits are of one surface: the segmentation cuts a torus or a cone into several runs. Two grooves of
 *  one size a few millimetres apart are two surfaces: the centres are held to the tube, not to the ring, and a cone
 *  to the other's surface, not to its apex. */
function sameFit(a: Fit, b: Fit): boolean {
  const tol = Math.max(0.05, 3 * Math.max(a.sigma, b.sigma))
  if (a.kind !== b.kind || !a.point || !b.point) return false
  if (a.kind === 'sphere') return Math.abs(a.radius - b.radius) <= tol && dist(a.point, b.point) <= Math.max(tol, 0.25 * a.radius)
  if (!a.axis || !b.axis) return false
  const along = dot(a.axis, b.axis)
  if (a.kind === 'torus') return Math.abs(along) > 0.999 && Math.abs(a.radius - b.radius) <= tol && Math.abs((a.minor ?? 0) - (b.minor ?? 0)) <= tol && dist(a.point, b.point) <= Math.max(tol, 0.25 * (a.minor ?? 0))
  // A cone's axis has a sense (the way it widens). The middle of b's surface, a ring of b's radius about the axis,
  // must lie on a's cone: the same cone read on another stretch has another radius, and another apex only by noise.
  const t = ((a.halfAngleDeg ?? 0) * Math.PI) / 180
  const middle = b.point.map((v, k) => v + (b.axis![k] * b.radius) / Math.tan(((b.halfAngleDeg ?? 0) * Math.PI) / 180))
  const h = dot(middle.map((v, k) => v - a.point![k]), a.axis)
  return along > 0.999 && Math.abs((a.halfAngleDeg ?? 0) - (b.halfAngleDeg ?? 0)) <= 2 && toLine(middle, a.point, a.axis) <= Math.max(tol, 0.02 * b.radius) && Math.abs(b.radius * Math.cos(t) - h * Math.sin(t)) <= tol
}

/** The curved runs upstream did not name a cylinder, each as a region without its id: a cone, a sphere or a torus
 *  where a fit was kept (runs of one surface joined), freeform otherwise. Largest first. */
export function typedRuns(r: ScanReadings): Omit<ScanRegion, 'id'>[] {
  const byId = new Map(r.regions.map((g) => [g.id, g]))
  const out: (Omit<ScanRegion, 'id'> & { fit?: Fit })[] = []
  for (const run of r.curvedRuns) {
    const strips = run.regions.flatMap((id) => byId.get(id) ?? [])
    if (run.cylinder || !strips.length) continue
    const box = strips.map((g) => g.box).reduce(union)
    const one = run.fit && out.find((x) => x.fit && sameFit(x.fit, run.fit!))
    if (one) {
      one.area += run.area
      one.sigma = Math.max(one.sigma, run.fit!.sigma)
      one.box = union(one.box, box)
      one.from.push(...run.regions)
      continue
    }
    const { kind, ...sizes } = run.fit ?? { kind: 'freeform' as const, sigma: Math.max(...strips.map((g) => g.sigma)) }
    out.push({ type: kind, ...sizes, area: run.area, box, from: [...run.regions], ...(run.along && !run.fit ? { along: run.along } : {}), ...(run.fit ? { fit: run.fit } : {}) })
  }
  return out.map(({ fit: _fit, ...g }) => g).sort((a, b) => b.area - a.area)
}

/** How far the leans of one cone's strips may differ, degrees, and how far round the axis they must turn: less is
 *  one sloping face cut in pieces. */
const LEAN_DEG = 3
const TURN_DEG = 20

/** Flat strips no run took that lean one way about a cylinder's axis and join smoothly, three or more: the facets
 *  the segmentation makes of a chamfer or a taper, offered as a run for upstream to fit a cone on. A guess, no
 *  fit: only the fit says it is one. */
export function leaningStrips(r: ScanReadings): CurvedRun[] {
  const inRun = new Set(r.curvedRuns.flatMap((c) => c.regions))
  const byId = new Map(r.regions.filter((g) => !g.curved && !inRun.has(g.id)).map((g) => [g.id, g]))
  const axes: V[] = []
  for (const run of [...r.curvedRuns].sort((a, b) => b.area - a.area)) if (run.cylinder && !axes.some((a) => Math.abs(dot(a, run.cylinder!.axis)) > 0.995)) axes.push(run.cylinder.axis)
  const deg = (v: number) => (Math.asin(Math.max(-1, Math.min(1, v))) * 180) / Math.PI
  const out: CurvedRun[] = []
  for (const a of axes) {
    // Square to the axis is a cylinder's strip, along it a face: neither leans.
    const lean = new Map([...byId.values()].flatMap((g) => (Math.abs(dot(g.normal, a)) > 0.1 && Math.abs(dot(g.normal, a)) < 0.995 ? [[g.id, deg(dot(g.normal, a))] as const] : [])))
    for (const first of lean.keys()) {
      if (!byId.has(first)) continue
      const group = [first]
      for (const id of group) for (const next of byId.get(id)!.smooth ?? []) if (!group.includes(next) && byId.has(next) && Math.abs((lean.get(next) ?? NaN) - lean.get(first)!) <= LEAN_DEG) group.push(next)
      // Round the axis: the normals without their part along it.
      const round = group.map((id) => byId.get(id)!.normal).map((n) => n.map((v, k) => v - a[k] * dot(n, a))).map((n) => n.map((v) => v / (Math.hypot(...n) || 1)))
      if (group.length < 3 || !round.some((n) => dot(n, round[0]) < Math.cos((TURN_DEG * Math.PI) / 180))) continue
      out.push({ regions: group, area: group.reduce((s, id) => s + byId.get(id)!.area, 0) })
      for (const id of group) byId.delete(id)
    }
    // A strip of this axis's own walls leans about no other: a warped face read as a wide cylinder gives an axis
    // any wall leans about. The axes come largest first.
    for (const g of [...byId.values()]) if (Math.abs(dot(g.normal, a)) <= 0.1) byId.delete(g.id)
  }
  return out
}

/** The scan's regions (jobs/<id>/regions.json): each flat face a plane, each cylinder of the graph with the strips
 *  the segmentation took for flat faces on it, then the other curved runs. A curved strip that no run took and
 *  that lies on no cylinder is no region. */
export function regionsOf(r: ScanReadings, graph: FeatureGraph): ScanRegion[] {
  const byId = new Map(r.regions.map((g) => [g.id, g]))
  const inRun = new Set(r.curvedRuns.flatMap((c) => c.regions))
  const out: Omit<ScanRegion, 'id'>[] = []
  // A cylinder's axis is placed by the graph, which also joins the runs of one cylinder: each run goes to the
  // graph's cylinder its strips lie a radius from.
  const cylinders = new Map<unknown, Omit<ScanRegion, 'id'>>()
  for (const run of r.curvedRuns) {
    const strips = run.regions.flatMap((id) => byId.get(id) ?? [])
    if (!run.cylinder || !strips.length) continue
    const off = (c: FeatureGraph['cylinders'][number]) => strips.reduce((s, g) => s + Math.abs(toLine(g.point, c.point, c.axis) - c.radius), 0) / strips.length
    const c = graph.cylinders.filter((c) => Math.abs(dot(c.axis, run.cylinder!.axis)) > 0.999).sort((a, b) => off(a) - off(b))[0]
    const placed = c && off(c) < Math.max(0.5, 0.1 * c.radius) ? c : null
    const box = strips.map((g) => g.box).reduce(union)
    const one = placed && cylinders.get(placed)
    if (one) {
      one.area += run.area
      one.box = union(one.box, box)
      one.from.push(...run.regions)
      continue
    }
    const region: Omit<ScanRegion, 'id'> = { type: 'cylinder', sigma: run.cylinder.sigma, area: run.area, box, from: [...run.regions], axis: placed?.axis ?? run.cylinder.axis, radius: placed?.radius ?? run.cylinder.radius, ...(placed ? { point: placed.point } : {}) }
    cylinders.set(placed ?? run, region)
    out.push(region)
  }
  // A round wall comes out in part as strips flat enough to pass for faces: a hundred "planes" on a tube.
  const planes: Omit<ScanRegion, 'id'>[] = []
  for (const g of r.regions) {
    if (inRun.has(g.id)) continue
    const one = cylinders.get(graph.cylinders.find((c) => cylinders.has(c) && onCylinder(g, c)))
    if (one) {
      one.area += g.area
      one.box = union(one.box, g.box)
      one.from.push(g.id)
    } else if (!g.curved) planes.push({ type: 'plane', sigma: g.sigma, area: g.area, box: g.box, from: [g.id], point: g.point, axis: g.normal })
  }
  return [...planes, ...out, ...typedRuns(r)].map((g, i) => ({ id: i + 1, ...g }))
}

/** How far p lies from the region's surface, and the surface's unit normal there; null for a region with no surface
 *  placed (a freeform, a cylinder the graph did not place). */
function surfaceAt(g: ScanRegion, p: V): { d: number; n: V } | null {
  const { point: c, axis: a } = g
  if (!c) return null
  const rel = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
  if (g.type === 'sphere' && g.radius !== undefined) {
    const l = Math.hypot(...rel) || 1
    return { d: Math.abs(l - g.radius), n: rel.map((v) => v / l) }
  }
  if (!a) return null
  const h = dot(rel, a)
  if (g.type === 'plane') return { d: Math.abs(h), n: a }
  const out = rel.map((v, k) => v - a[k] * h)
  const rho = Math.hypot(...out) || 1
  const radial = out.map((v) => v / rho)
  if (g.type === 'cylinder' && g.radius !== undefined) return { d: Math.abs(rho - g.radius), n: radial }
  if (g.type === 'cone' && g.halfAngleDeg !== undefined) {
    // From the apex, the axis the way the cone widens: behind the apex is the other nappe, no part of it.
    const t = (g.halfAngleDeg * Math.PI) / 180
    return h <= 0 ? null : { d: Math.abs(rho * Math.cos(t) - h * Math.sin(t)), n: radial.map((v, k) => v * Math.cos(t) - a[k] * Math.sin(t)) }
  }
  if (g.type === 'torus' && g.radius !== undefined && g.minor !== undefined) {
    const q = Math.hypot(rho - g.radius, h) || 1
    return { d: Math.abs(q - g.minor), n: radial.map((v, k) => (v * (rho - g.radius!) + a[k] * h) / q) }
  }
  return null
}

/** Which region each scan vertex belongs to (regions.bin: a region's id, 0 for none), for the pilot to colour. A
 *  vertex goes to the region whose surface it lies nearest, inside that region's box, within the band and facing as
 *  the surface does (a plane's own side; either side of a round surface, a bore and a boss alike). What a region
 *  without a placed surface has in its box and nobody took is its own. Less exact at the borders than upstream's
 *  own growth, which gives no vertex lists. */
export function membership(positions: Float32Array, index: Uint32Array, regions: ScanRegion[], band: number, maxDeg = 15): Uint16Array {
  const count = positions.length / 3
  const normals = new Float32Array(positions.length)
  for (let t = 0; t + 2 < index.length; t += 3) {
    const [i, j, k] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3]
    const u = [positions[j] - positions[i], positions[j + 1] - positions[i + 1], positions[j + 2] - positions[i + 2]]
    const v = [positions[k] - positions[i], positions[k + 1] - positions[i + 1], positions[k + 2] - positions[i + 2]]
    // The cross product's length is twice the triangle's area: large triangles weigh more.
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    for (const at of [i, j, k]) for (let c = 0; c < 3; c++) normals[at + c] += n[c]
  }
  const agree = Math.cos((maxDeg * Math.PI) / 180)
  const inBox = (g: ScanRegion, p: V) => p.every((v, k) => v >= g.box.min[k] - band && v <= g.box.max[k] + band)
  const out = new Uint16Array(count)
  for (let i = 0; i < count; i++) {
    const p = [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]
    const n = [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]]
    const l = Math.hypot(...n) || 1
    let best = band
    let unplaced = 0
    for (const g of regions) {
      if (!inBox(g, p)) continue
      const s = surfaceAt(g, p)
      if (!s) {
        // A cone's other nappe is no "region without a surface".
        if (!unplaced && !(g.type === 'cone' && g.point)) unplaced = g.id
        continue
      }
      const facing = dot(n, s.n) / l
      if (s.d <= best && (g.type === 'plane' ? facing : Math.abs(facing)) >= agree) {
        best = s.d
        out[i] = g.id
      }
    }
    if (!out[i]) out[i] = unplaced
  }
  return out
}
