// SPDX-License-Identifier: AGPL-3.0-only
// The scan's feature graph, worked out with no LLM: the planar regions and the
// round surfaces the scan was segmented into become planes, holes and bosses
// with their axes, likely extrusion directions, mirror planes and repeats —
// compact JSON the planner reads in place of the mesh. Pure geometry: the
// readings come in already taken off the scan (the adapter takes them).
import type { FeatureGraph } from '../../../shared/src/journal.ts'
import { typedRuns, type Fit } from './regions.ts'

type V = number[]
export interface Region {
  id: number
  normal: V
  point: V
  sigma: number
  area: number
  box: { min: V; max: V }
  curved: boolean
  /** The regions it joins across a smooth edge: strips of one surface. */
  smooth?: number[]
}
export interface CurvedRun {
  regions: number[]
  area: number
  cylinder?: { radius: number; axis: V; sigma: number }
  /** The direction upstream says to extrude the run's profile along. */
  along?: V
  /** The cone, sphere or torus Eitri found the run to be (core/regions.ts); absent: none, or not looked for. */
  fit?: Fit
}
export interface ScanReadings {
  bounds: { min: V; max: V }
  noise: number | null
  notes: string[]
  regions: Region[]
  curvedRuns: CurvedRun[]
  /** The typing of the curved runs was cut short: these readings are not kept for the next job on the scan. */
  untyped?: true
}

const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const sub = (a: V, b: V) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: V, b: V) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: V, k: number) => [a[0] * k, a[1] * k, a[2] * k]
const len = (a: V) => Math.hypot(a[0], a[1], a[2])
const unit = (a: V) => mul(a, 1 / (len(a) || 1))
const r4 = (v: number) => Math.round(v * 1e4) / 1e4
const rv = (a: V) => a.map(r4)
/** A direction with its sign fixed (largest component positive), so ±n compare equal. */
const canonical = (n: V) => {
  const k = [0, 1, 2].reduce((m, i) => (Math.abs(n[i]) > Math.abs(n[m]) ? i : m), 0)
  return n[k] < 0 ? mul(n, -1) : n
}
/** Distance from point p to the line through c along unit a. */
const toLine = (p: V, c: V, a: V) => len(sub(sub(p, c), mul(a, dot(sub(p, c), a))))
/** The point of the line nearest the origin: one name for the same axis. */
const footOfOrigin = (c: V, a: V) => sub(c, mul(a, dot(c, a)))
const corners = (b: { min: V; max: V }) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]])

const PARALLEL = 0.999
const MAX_PLANES = 40

type Cyl = FeatureGraph['cylinders'][number] & { regionIds: number[] }

/** Whether a strip the segmentation took for a flat face lies on the cylinder: square to its axis, between its
 *  ends, and a radius from its axis on the side a hole or a boss faces. */
export function onCylinder(g: Pick<Region, 'normal' | 'point'>, c: Pick<Cyl, 'kind' | 'axis' | 'point' | 'radius' | 'from' | 'to'>): boolean {
  const n = unit(g.normal)
  if (Math.abs(dot(n, c.axis)) > 0.1) return false
  const h = dot(g.point, c.axis)
  if (h < c.from - 1 || h > c.to + 1) return false
  return toLine(add(g.point, mul(n, c.kind === 'hole' ? c.radius : -c.radius)), c.point, c.axis) < Math.max(0.1, 0.05 * c.radius)
}

/** Capped like the planes: the graph goes on the agent's command line. */
const MAX_OF_A_KIND = 20
/** The curved surfaces that are no cylinder, by kind; a kind with none is left out. */
function curvedKinds(r: ScanReadings): Pick<FeatureGraph, 'cones' | 'spheres' | 'tori' | 'freeforms'> {
  const runs = typedRuns(r)
  const of = <T>(type: string, letter: string, row: (g: (typeof runs)[number]) => T) => {
    const rows = runs.filter((g) => g.type === type).slice(0, MAX_OF_A_KIND).map((g, i) => ({ id: `${letter}${i + 1}`, ...row(g) }))
    return rows.length ? rows : undefined
  }
  const fit = (g: (typeof runs)[number]) => ({ sigma: r4(g.sigma), area: Math.round(g.area * 10) / 10 })
  const kinds = {
    cones: of('cone', 'K', (g) => ({ apex: rv(g.point!), axis: rv(g.axis!), halfAngleDeg: r4(g.halfAngleDeg!), ...fit(g) })),
    spheres: of('sphere', 'S', (g) => ({ center: rv(g.point!), radius: r4(g.radius!), ...fit(g) })),
    tori: of('torus', 'T', (g) => ({ center: rv(g.point!), axis: rv(g.axis!), radius: r4(g.radius!), minor: r4(g.minor!), ...fit(g) })),
    freeforms: of('freeform', 'F', (g) => ({ box: { min: rv(g.box.min), max: rv(g.box.max) }, area: Math.round(g.area * 10) / 10, ...(g.along ? { along: rv(g.along) } : {}) })),
  }
  return Object.fromEntries(Object.entries(kinds).filter(([, v]) => v)) as Pick<FeatureGraph, 'cones' | 'spheres' | 'tori' | 'freeforms'>
}

export function buildFeatureGraph(r: ScanReadings): FeatureGraph {
  const byId = new Map(r.regions.map((g) => [g.id, g]))

  // 1. Round surfaces. A strip's point moved R along its normal lands on the
  //    axis: towards it for a hole (the normal looks into the hole), away for a boss.
  let cyls: Cyl[] = []
  for (const run of r.curvedRuns) {
    if (!run.cylinder) continue
    const a = unit(run.cylinder.axis)
    const R = run.cylinder.radius
    const strips = run.regions.map((id) => byId.get(id)).filter((g): g is Region => Boolean(g))
    if (!strips.length) continue
    const spread = (s: number) => {
      const pts = strips.map((g) => add(g.point, mul(unit(g.normal), s * R)))
      const c = mul(pts.reduce(add, [0, 0, 0]), 1 / pts.length)
      return { c, err: Math.max(...pts.map((p) => toLine(p, c, a))) }
    }
    const hole = spread(1)
    const boss = spread(-1)
    // One strip lands on "an axis" either way: its box centre, inside the arc, says which side the axis is on.
    const g0 = strips[0]
    const inward = strips.length === 1 ? dot(sub(mul(add(g0.box.min, g0.box.max), 0.5), g0.point), g0.normal) : 0
    const best = strips.length === 1 && inward !== 0 ? (inward > 0 ? hole : boss) : hole.err <= boss.err ? hole : boss
    const along = strips.flatMap((g) => corners(g.box).map((p) => dot(p, a)))
    cyls.push({
      id: '',
      kind: best === hole ? 'hole' : 'boss',
      radius: R,
      axis: a,
      point: footOfOrigin(best.c, a),
      from: Math.min(...along),
      to: Math.max(...along),
      sigma: run.cylinder.sigma,
      area: run.area,
      regionIds: [...run.regions],
    })
  }

  // 2. One surface the segmentation cut into several runs is one cylinder.
  const same = (x: Cyl, y: Cyl) =>
    x.kind === y.kind && Math.abs(dot(x.axis, y.axis)) > PARALLEL && Math.abs(x.radius - y.radius) <= Math.max(0.05, 3 * Math.max(x.sigma, y.sigma)) && toLine(y.point, x.point, x.axis) < 0.25 * x.radius
  const merged: Cyl[] = []
  for (const c of cyls) {
    const m = merged.find((x) => same(x, c))
    if (!m) {
      merged.push(c)
      continue
    }
    const w = m.area + c.area
    m.radius = (m.radius * m.area + c.radius * c.area) / w
    m.sigma = Math.max(m.sigma, c.sigma)
    m.area = w
    // from/to are measured along each run's own axis: one pointing the other way reads them negated.
    const [from, to] = dot(m.axis, c.axis) < 0 ? [-c.to, -c.from] : [c.from, c.to]
    m.from = Math.min(m.from, from)
    m.to = Math.max(m.to, to)
    m.regionIds.push(...c.regionIds)
  }
  cyls = merged

  // 3. Strips the segmentation took for flat faces but which lie on a cylinder belong to it.
  const claimed = new Set(cyls.flatMap((c) => c.regionIds))
  for (const g of r.regions) {
    if (claimed.has(g.id) || g.curved) continue
    const c = cyls.find((c) => onCylinder(g, c))
    if (c) {
      c.area += g.area
      c.regionIds.push(g.id)
      claimed.add(g.id)
    }
  }
  cyls.sort((a, b) => b.area - a.area).forEach((c, i) => (c.id = `C${i + 1}`))

  // 4. Planes: what is left flat, coplanar pieces joined, the largest kept. The strips of a cone, a sphere or a
  //    torus are no faces.
  for (const run of r.curvedRuns) if (run.fit) for (const id of run.regions) claimed.add(id)
  const total = r.regions.reduce((s, g) => s + g.area, 0)
  type P = FeatureGraph['planes'][number]
  const planes: P[] = []
  for (const g of [...r.regions].sort((a, b) => b.area - a.area)) {
    if (claimed.has(g.id) || g.curved || g.area < 0.002 * total) continue
    const n = unit(g.normal)
    const offset = dot(n, g.point)
    const p = planes.find((p) => dot(p.normal, n) > 0.9998 && Math.abs(p.offset - offset) < Math.max(0.05, 3 * g.sigma))
    if (p) {
      p.area += g.area
      p.box = { min: p.box.min.map((v, i) => Math.min(v, g.box.min[i])), max: p.box.max.map((v, i) => Math.max(v, g.box.max[i])) }
    } else planes.push({ id: '', normal: n, offset, area: g.area, sigma: g.sigma, box: g.box })
  }
  const kept = planes.slice(0, MAX_PLANES)
  kept.forEach((p, i) => (p.id = `P${i + 1}`))

  // 4b. Segmentation stops short of every edge, so a cylinder's ends are read
  //     too short: each end goes to the nearest face square to its axis, within reach.
  for (const c of cyls) {
    const reach = Math.min(3, Math.max(1, c.radius))
    const ends = kept.filter((p) => Math.abs(dot(p.normal, c.axis)) > PARALLEL).map((p) => dot(p.normal, c.axis) * p.offset)
    const snap = (h: number) => ends.reduce((best, e) => (Math.abs(e - h) < Math.abs(best - h) ? e : best), Infinity)
    const [lo, hi] = [snap(c.from), snap(c.to)]
    if (Math.abs(lo - c.from) <= reach) c.from = lo
    if (Math.abs(hi - c.to) <= reach) c.to = hi
  }

  // 5. Axes: cylinders sharing one, with their radii (a stepped shaft, a counterbore).
  const axes: (FeatureGraph['axes'][number] & { of: string[] })[] = []
  for (const c of cyls) {
    const ax = axes.find((x) => Math.abs(dot(x.dir, c.axis)) > PARALLEL && toLine(c.point, x.point, x.dir) < 0.2)
    if (ax) {
      if (!ax.radii.some((r) => Math.abs(r - c.radius) < 0.02)) ax.radii.push(c.radius)
      ax.of.push(c.id)
    } else axes.push({ id: `A${axes.length + 1}`, dir: canonical(c.axis), point: c.point, radii: [c.radius], of: [c.id] })
  }
  axes.forEach((a) => a.radii.sort((x, y) => y - x))

  // 6. Opposite parallel faces: an extrusion's depth along their normal; similar
  //    areas either side of a mid plane: a mirror plane to check.
  const extrusions: FeatureGraph['extrusions'] = []
  const symmetries: FeatureGraph['symmetries'] = []
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      const [p, q] = [kept[i], kept[j]]
      if (dot(p.normal, q.normal) > -PARALLEL) continue
      const dir = canonical(p.normal)
      const s = dot(dir, p.normal) // +1 or -1
      // p: n·x = o_p; q: −n·x = o_q, i.e. n·x = −o_q.
      const [hp, hq] = [s * p.offset, -s * q.offset]
      extrusions.push({ dir, depth: Math.abs(hp - hq), planes: [p.id, q.id] })
      if (Math.abs(p.area - q.area) <= 0.1 * Math.max(p.area, q.area)) symmetries.push({ normal: dir, offset: (hp + hq) / 2, planes: [p.id, q.id] })
    }
  }
  const areaOf = (ids: string[]) => ids.reduce((s, id) => s + (kept.find((p) => p.id === id)?.area ?? 0), 0)
  extrusions.sort((a, b) => areaOf(b.planes) - areaOf(a.planes))
  // Each candidate checked as upstream's scan_segment { symmetric } pairs regions, on the graph's own faces: a
  // plane that mirrors most of the part onto itself is the one to build half of and mirror.
  const checked = symmetries.slice(0, 10).map((m) => ({ ...m, ...mirrorTwins(m, kept, cyls) }))
  checked.sort((a, b) => b.matchedPct - a.matchedPct || areaOf(b.planes) - areaOf(a.planes))

  // 7. Repeats: holes or bosses of one size on parallel axes.
  const patterns: FeatureGraph['patterns'] = []
  const done = new Set<string>()
  for (const c of cyls) {
    if (done.has(c.id)) continue
    const group = cyls.filter((d) => d.kind === c.kind && Math.abs(d.radius - c.radius) < 0.05 && Math.abs(dot(d.axis, c.axis)) > PARALLEL)
    if (group.length < 2) continue
    group.forEach((d) => done.add(d.id))
    const centre = mul(group.map((d) => d.point).reduce(add, [0, 0, 0]), 1 / group.length)
    const radii = group.map((d) => len(sub(d.point, centre)))
    const ring = group.length >= 3 && Math.max(...radii) - Math.min(...radii) < 0.05 * Math.max(...radii, 1)
    patterns.push({
      kind: ring ? 'circular' : 'linear',
      of: group.map((d) => d.id),
      count: group.length,
      detail: ring ? `${group.length} × Ø${r4(2 * c.radius)} on a circle Ø${r4(2 * radii[0])} about ${rv(centre).join(', ')}` : `${group.length} × Ø${r4(2 * c.radius)}`,
    })
  }

  return {
    size: { min: rv(r.bounds.min), max: rv(r.bounds.max) },
    noise: r.noise,
    planes: kept.map((p) => ({ ...p, normal: rv(p.normal), offset: r4(p.offset), area: Math.round(p.area * 10) / 10, sigma: r4(p.sigma), box: { min: rv(p.box.min), max: rv(p.box.max) } })),
    cylinders: cyls.map(({ regionIds: _ids, ...c }) => ({ ...c, radius: r4(c.radius), axis: rv(c.axis), point: rv(c.point), from: r4(c.from), to: r4(c.to), sigma: r4(c.sigma), area: Math.round(c.area * 10) / 10 })),
    axes: axes.map((a) => ({ ...a, dir: rv(a.dir), point: rv(a.point), radii: a.radii.map(r4) })),
    extrusions: extrusions.slice(0, 10).map((e) => ({ ...e, dir: rv(e.dir), depth: r4(e.depth) })),
    // Capped like the extrusions: 40 planes make up to 780 pairs, and the graph goes on the agent's command line.
    symmetries: checked.map((s) => ({ ...s, normal: rv(s.normal), offset: r4(s.offset) })),
    patterns,
    ...curvedKinds(r),
    // Said outright: a planner read rounded edges into the margin once.
    notes: [...r.notes, 'Plane boxes stop about 1 mm short of every edge (a margin of the segmentation, not a round or a chamfer): a round shows up as a cylinder or not at all.'],
  }
}

/** How far a centre may lie from its twin's mirrored, mm, as upstream's mirror pairing allows: half the larger side, plus 1. */
const twinReach = (areaA: number, areaB: number) => 0.5 * Math.sqrt(Math.max(areaA, areaB)) + 1
const boxCentre = (b: { min: V; max: V }) => mul(add(b.min, b.max), 0.5)

/** The planes and cylinders that mirror each other across n·x = d (a face straddling it is its own twin), and the
 *  share of their area that has a twin. Both ways: a twin is kept only when each is the other's best match. */
export function mirrorTwins(m: { normal: V; offset: number }, planes: FeatureGraph['planes'], cyls: FeatureGraph['cylinders']): { twins: [string, string][]; matchedPct: number } {
  const u = unit(m.normal)
  const flipDir = (v: V) => sub(v, mul(u, 2 * dot(v, u)))
  const flipPoint = (p: V) => sub(p, mul(u, 2 * (dot(p, u) - m.offset)))
  // One record per face: its id, area, centre, direction (a plane's normal, a cylinder's axis up to sign) and what else must match.
  type F = { id: string; area: number; centre: V; dir: V; axial: boolean; radius: number; kind: string }
  const faces: F[] = [
    ...planes.map((p) => ({ id: p.id, area: p.area, centre: boxCentre(p.box), dir: p.normal, axial: false, radius: 0, kind: 'plane' })),
    ...cyls.map((c) => ({ id: c.id, area: c.area, centre: add(c.point, mul(c.axis, (c.from + c.to) / 2)), dir: c.axis, axial: true, radius: c.radius, kind: c.kind })),
  ]
  const best = faces.map((a) => {
    const dir = flipDir(a.dir)
    const centre = flipPoint(a.centre)
    let pick = -1
    let score = Infinity
    faces.forEach((b, k) => {
      if (b.kind !== a.kind || Math.max(a.area, b.area) > 1.5 * Math.min(a.area, b.area)) return
      if (a.axial ? Math.abs(dot(dir, b.dir)) < PARALLEL || Math.abs(a.radius - b.radius) > 0.05 : dot(dir, b.dir) < PARALLEL) return
      const d = len(sub(centre, b.centre))
      if (d <= twinReach(a.area, b.area) && d < score) [pick, score] = [k, d]
    })
    return pick
  })
  const twins: [string, string][] = []
  let matched = 0
  faces.forEach((a, i) => {
    const k = best[i]
    if (k < 0 || best[k] !== i) return
    matched += a.area
    if (k > i) twins.push([a.id, faces[k].id])
  })
  const total = faces.reduce((t, f) => t + f.area, 0)
  return { twins, matchedPct: total ? Math.round((1000 * matched) / total) / 10 : 0 }
}

/** The alignment the app applied to the scan: p' = R p + t, R row-major. */
export interface Pose {
  r: number[]
  t: number[]
}

/** The graph in the aligned frame: it is read before the alignment, and everything built after stands in that frame
 *  (on a real part turned 132° and moved 280 mm, the agent was still given the old places). Ids stay, for the plan
 *  names them. `size`: the aligned scan's own box, which the old one turned would only be loose about. */
export function poseGraph(g: FeatureGraph, { r, t }: Pose, size: FeatureGraph['size']): FeatureGraph {
  // + 0: no -0 in what the agent reads.
  const v4 = (a: V) => a.map((x) => r4(x) + 0)
  const turned = (d: V) => [0, 3, 6].map((i) => r[i] * d[0] + r[i + 1] * d[1] + r[i + 2] * d[2])
  const dir = (d: V) => v4(turned(d))
  const place = (p: V) => add(turned(p), t)
  const at = (p: V) => v4(place(p))
  /** What a coordinate along d gains: d is turned but never re-signed, or offsets and ends would change sides. */
  const shift = (d: V) => dot(turned(d), t)
  const foot = (p: V, d: V) => v4(footOfOrigin(place(p), unit(turned(d))))
  const box = (b: { min: V; max: V }) => {
    const c = corners(b).map(place)
    return { min: v4([0, 1, 2].map((k) => Math.max(size.min[k], Math.min(...c.map((p) => p[k]))))), max: v4([0, 1, 2].map((k) => Math.min(size.max[k], Math.max(...c.map((p) => p[k]))))) }
  }
  /** A flat face's box held to its plane along the axis it faces most: turned alone, a level face read 100 mm deep. */
  const thin = (b: { min: V; max: V }, n: V, offset: number, sigma: number) => {
    const k = [0, 1, 2].reduce((m, i) => (Math.abs(n[i]) > Math.abs(n[m]) ? i : m), 0)
    const reach = corners(b).map((c) => (offset - dot(n, c) + n[k] * c[k]) / n[k])
    const low = Math.max(b.min[k], Math.min(...reach) - 3 * sigma)
    const high = Math.min(b.max[k], Math.max(...reach) + 3 * sigma)
    // Read past the part's box by its noise: the box stays as it was rather than turn inside out.
    if (low > high) return b
    return { min: v4(b.min.map((v, i) => (i === k ? low : v))), max: v4(b.max.map((v, i) => (i === k ? high : v))) }
  }
  const around = (detail: string) => detail.replace(/ about (-?[\d.e-]+), (-?[\d.e-]+), (-?[\d.e-]+)$/, (_, ...p) => ` about ${at(p.slice(0, 3).map(Number)).join(', ')}`)
  return {
    ...g,
    size,
    planes: g.planes.map((p) => {
      const [normal, offset] = [dir(p.normal), r4(p.offset + shift(p.normal))]
      return { ...p, normal, offset, box: thin(box(p.box), normal, offset, p.sigma) }
    }),
    cylinders: g.cylinders.map((c) => ({ ...c, axis: dir(c.axis), point: foot(c.point, c.axis), from: r4(c.from + shift(c.axis)), to: r4(c.to + shift(c.axis)) })),
    axes: g.axes.map((a) => ({ ...a, dir: dir(a.dir), point: foot(a.point, a.dir) })),
    extrusions: g.extrusions.map((e) => ({ ...e, dir: dir(e.dir) })),
    symmetries: g.symmetries.map((m) => ({ ...m, normal: dir(m.normal), offset: r4(m.offset + shift(m.normal)) })),
    patterns: g.patterns.map((p) => ({ ...p, detail: around(p.detail) })),
    ...(g.cones ? { cones: g.cones.map((c) => ({ ...c, apex: at(c.apex), axis: dir(c.axis) })) } : {}),
    ...(g.spheres ? { spheres: g.spheres.map((c) => ({ ...c, center: at(c.center) })) } : {}),
    ...(g.tori ? { tori: g.tori.map((c) => ({ ...c, center: at(c.center), axis: dir(c.axis) })) } : {}),
    ...(g.freeforms ? { freeforms: g.freeforms.map((f) => ({ ...f, box: box(f.box), ...(f.along ? { along: dir(f.along) } : {}) })) } : {}),
    notes: [...g.notes, "Plane and freeform boxes were turned with the scan's alignment: they are looser than the faces."],
  }
}
