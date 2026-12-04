// SPDX-License-Identifier: AGPL-3.0-only
// The scan's regions as Eitri types them: upstream cuts the scan into flat regions and joins the strips of a round
// surface into runs; here a run is told a cone, a sphere or a torus from the fits upstream made of it, or freeform.
// Pure: the fits come in already made (the adapter asks for them).
import type { FeatureGraph, ScanRegion } from '../../../shared/src/journal.ts'
import type { ScanReadings } from './feature-graph.ts'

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

/** Whether two fits are of one surface: the segmentation cuts a torus or a cone into several runs. */
function sameFit(a: Fit, b: Fit): boolean {
  const tol = Math.max(0.05, 3 * Math.max(a.sigma, b.sigma))
  if (a.kind !== b.kind || Math.abs(a.radius - b.radius) > tol || dist(a.point ?? [0, 0, 0], b.point ?? [0, 0, 0]) > Math.max(tol, 0.25 * a.radius)) return false
  if (a.kind === 'sphere') return true
  const along = dot(a.axis ?? [0, 0, 1], b.axis ?? [0, 0, 1])
  // A cone's axis has a sense (the way it widens), a torus's has none.
  return a.kind === 'cone' ? along > 0.999 && Math.abs((a.halfAngleDeg ?? 0) - (b.halfAngleDeg ?? 0)) <= 2 : Math.abs(along) > 0.999 && Math.abs((a.minor ?? 0) - (b.minor ?? 0)) <= tol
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

/** The scan's regions (jobs/<id>/regions.json): each flat face a plane, each cylinder of the graph, then the other
 *  curved runs. A flat strip of a round surface that no run took is no region. */
export function regionsOf(r: ScanReadings, graph: FeatureGraph): ScanRegion[] {
  const byId = new Map(r.regions.map((g) => [g.id, g]))
  const inRun = new Set(r.curvedRuns.flatMap((c) => c.regions))
  const out: Omit<ScanRegion, 'id'>[] = r.regions.filter((g) => !g.curved && !inRun.has(g.id)).map((g) => ({ type: 'plane', sigma: g.sigma, area: g.area, box: g.box, from: [g.id], point: g.point, axis: g.normal }))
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
  return [...out, ...typedRuns(r)].map((g, i) => ({ id: i + 1, ...g }))
}
