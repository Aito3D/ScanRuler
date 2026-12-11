// SPDX-License-Identifier: AGPL-3.0-only
// The measurement sheet: the readings an agent nearly always takes of a scan, taken once before it starts. Here, where
// to cut the scan (from the feature graph, in the aligned frame) and how the readings are written down. Pure: the
// adapter makes the cuts and the fits.
import type { FeatureGraph } from '../../../shared/src/journal.ts'

type V = number[]
/** A world axis, or a direction of the part's own that leans off them: L, and M square to it. */
export type Along = 'x' | 'y' | 'z' | 'L' | 'M'
type World = 'x' | 'y' | 'z'
export interface Directions {
  /** The world axis most of the flat area is square to. */
  primary: World
  /** area: the flat area square to it, mm². */
  dirs: { along: Along; dir: V; area: number }[]
}
/** A face square to a direction; facing: the way it looks along it. */
export interface Level {
  at: number
  facing: 1 | -1
  /** Its middle, in the part's frame, when a height map saw it. */
  place?: V
}
export interface Cut {
  name: string
  along: Along
  offset: number
  /** axis: through a hole's or a boss's; material: inside a wall or a plate; gap: between two other levels. */
  why: 'axis' | 'material' | 'gap'
}
/** A piece of an outline, in the sketch's own coordinates. */
export interface Piece {
  kind: string
  a?: V
  b?: V
  center?: V
  radius?: number
  /** An arc's turn from a to b, degrees, positive from u towards v. */
  sweep?: number
}
export interface Outline {
  cut: Cut
  normal: V
  u: V
  v: V
  chains: { closed: boolean; pieces: Piece[] }[]
  /** Outlines of the cut that are not in `chains`: past the number asked for, and those no fit was found for. */
  missing?: { more: number; unfitted: number }
}
export interface SheetLevel {
  along: Along
  /** The side it is seen from. */
  from: '+' | '-'
  at: number
  sigma: number
  area: number
  /** Its middle, in the part's frame. */
  place: V
  /** Its extent across a world axis, as the other two run. */
  box?: { min: V; max: V }
}
export interface Wall {
  deg: number
  sigma: number
  facing: V
  at: V
  area: number
}

const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a: V, b: V) => a.map((v, i) => v + b[i])
const mul = (a: V, k: number) => a.map((v) => v * k)
const unit = (a: V) => mul(a, 1 / (Math.hypot(...a) || 1))

const WORLD: Record<World, V> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }
/** Square to a direction: within 2.6° of it. */
export const SQUARE = 0.999
const OFF_AXES = Math.cos((2 * Math.PI) / 180)
const leans = (d: V) => Math.max(...d.map(Math.abs)) < OFF_AXES
/** The share of the flat area a leaning direction must hold to be cut along. */
const LEAN_SHARE = 0.1

/** Directions within `SQUARE` of each other as one, their weighted mean, the heaviest first. */
function families(of: { dir: V; area: number }[]): { dir: V; area: number }[] {
  const out: { sum: V; first: V; area: number }[] = []
  for (const { dir, area } of [...of].sort((a, b) => b.area - a.area)) {
    const f = out.find((o) => Math.abs(dot(o.first, dir)) > SQUARE)
    if (!f) out.push({ sum: mul(dir, area), first: dir, area })
    else {
      f.sum = add(f.sum, mul(dir, dot(f.first, dir) < 0 ? -area : area))
      f.area += area
    }
  }
  return out.map((f) => ({ dir: unit(f.sum), area: f.area })).sort((a, b) => b.area - a.area)
}

/** The directions the part is made along: the world axes, and up to two of its own where its walls lean. */
export function directionsOf(g: FeatureGraph): Directions {
  const flat = g.planes.map((p) => ({ dir: p.normal, area: p.area }))
  const total = flat.reduce((s, p) => s + p.area, 0)
  const squareTo = (d: V) => flat.reduce((s, p) => s + (Math.abs(dot(p.dir, d)) > SQUARE ? p.area : 0), 0)
  const world = (['z', 'x', 'y'] as const).map((along) => ({ along: along as Along, dir: WORLD[along], area: squareTo(WORLD[along]) }))
  // z stays first on a tie: the alignment puts the base there.
  const first = world.reduce((m, d) => (d.area > m.area ? d : m))
  const dirs = [first, ...world.filter((d) => d !== first)]
  const askew = families(flat.filter((p) => leans(p.dir)))
  if (total > 0 && askew.reduce((s, f) => s + f.area, 0) >= LEAN_SHARE * total) {
    const bored = families(g.cylinders.map((c) => ({ dir: c.axis, area: c.area })).filter((c) => leans(c.dir)))[0]
    const L = (bored ?? askew[0]).dir
    dirs.push({ along: 'L', dir: L, area: squareTo(L) })
    const beside = askew.find((f) => Math.abs(dot(f.dir, L)) < 0.05 && f.area >= LEAN_SHARE * total)
    if (beside) {
      const M = unit(add(beside.dir, mul(L, -dot(beside.dir, L))))
      dirs.push({ along: 'M', dir: M, area: squareTo(M) })
    }
  }
  return { primary: first.along as World, dirs }
}

const CUTS_MAX = 14
const AXIS_CUTS = 3
/** The least share of a full turn a cylinder must show to be cut through: a part's wide corner arcs are cylinders too,
 *  larger than its holes (on a real cap, R 32 at 11 % of a turn against the bore's 21 %). */
const TURN_SHARE = 0.15

/** Where to cut the scan, the most useful first. `mapped`: levels read off height maps, beside the graph's faces. */
export function chooseCuts(g: FeatureGraph, d: Directions, mapped: Partial<Record<Along, Level[]>>, tolerance: number): Cut[] {
  const total = g.planes.reduce((s, p) => s + p.area, 0)
  const cuts: Cut[] = []
  const of = (along: Along) => cuts.filter((c) => c.along === along)
  const limit = (along: Along) => (along === d.primary ? 5 : along === 'L' || along === 'M' ? 4 : 2)
  const take = (along: Along, at: number, why: Cut['why']): boolean => {
    // A tenth, so that the name says the place; + 0: no Z-0.
    const offset = Math.round(at * 10) / 10 + 0
    if (of(along).length >= limit(along) || of(along).some((c) => Math.abs(c.offset - offset) <= tolerance)) return false
    cuts.push({ name: `${along.toUpperCase()}${offset}`, along, offset, why })
    return true
  }

  let through = 0
  for (const c of [...g.cylinders].sort((a, b) => b.area - a.area)) {
    if (through >= AXIS_CUTS) break
    if (c.area < TURN_SHARE * 2 * Math.PI * c.radius * Math.abs(c.to - c.from)) continue
    const holds = d.dirs.filter((k) => Math.abs(dot(k.dir, c.axis)) < 0.02)
    if (!holds.length) continue
    const along = holds.reduce((m, k) => (of(k.along).length < of(m.along).length ? k : m))
    if (take(along.along, dot(along.dir, c.point), 'axis')) through++
  }

  for (const { along, dir } of d.dirs) {
    const seen: (Level & { area: number })[] = g.planes
      .filter((p) => Math.abs(dot(p.normal, dir)) > SQUARE && p.area >= 0.005 * total)
      .map((p) => {
        // The middle of the face, put on its plane: a face a degree off the direction has no one place along it.
        const mid = mul(add(p.box.min, p.box.max), 0.5)
        return { at: dot(add(mid, mul(p.normal, p.offset - dot(p.normal, mid))), dir), facing: dot(p.normal, dir) > 0 ? 1 : -1, area: p.area }
      })
    const levels: typeof seen = []
    for (const l of [...seen, ...(mapped[along] ?? []).map((m) => ({ ...m, area: 0 }))].sort((a, b) => b.area - a.area))
      if (!levels.some((k) => k.facing === l.facing && Math.abs(k.at - l.at) <= 2 * tolerance)) levels.push(l)
    levels.sort((a, b) => a.at - b.at)
    const gaps = levels.slice(1).flatMap((hi, i) => {
      const lo = levels[i]
      return hi.at - lo.at < 2 * tolerance ? [] : [{ at: (lo.at + hi.at) / 2, wide: hi.at - lo.at, why: lo.facing < 0 && hi.facing > 0 ? ('material' as const) : ('gap' as const) }]
    })
    // Ribs lean off a base that is square to another axis: their tops have no face of the same direction under them.
    const top = along === 'L' && !gaps.some((k) => k.why === 'material') ? (mapped.L ?? []).find((m) => m.place) : undefined
    if (top) {
      const primary = WORLD[d.primary]
      const down = g.planes
        .filter((p) => Math.abs(dot(p.normal, primary)) > SQUARE && Math.abs(dot(p.normal, dir)) > 0.5)
        .map((p) => ((p.offset - dot(p.normal, top.place!)) / dot(p.normal, dir)) * -top.facing)
        .filter((s) => s >= 2 * tolerance)
      if (down.length) take(along, top.at - (top.facing * Math.min(...down)) / 2, 'material')
    }
    for (const why of ['material', 'gap'] as const) for (const k of gaps.filter((q) => q.why === why).sort((a, b) => b.wide - a.wide)) take(along, k.at, why)
  }

  for (const { along } of [...d.dirs].sort((a, b) => a.area - b.area))
    while (cuts.length > CUTS_MAX) {
      const last = cuts.findLastIndex((c) => c.along === along && c.why !== 'axis')
      if (last < 0) break
      cuts.splice(last, 1)
    }
  const rank = { axis: 0, material: 1, gap: 2 }
  return cuts.sort((a, b) => rank[a.why] - rank[b.why])
}

/** The sheet is in every session's task: about 15 k tokens at most. */
export const SHEET_MAX = 40_000

const f2 = (v: number) => (Math.round(v * 100) / 100 + 0).toFixed(2)
const at = (p: V) => `(${p.map(f2).join(', ')})`
/** A direction: short where it is an axis. */
const way = (p: V) => `(${p.map((v) => String(Math.round(v * 1e4) / 1e4 + 0)).join(', ')})`
const pieceText = (p: Piece) => [p.kind, ...(p.center ? [`c ${at(p.center)}`] : []), ...(p.radius === undefined ? [] : [`r ${f2(p.radius)}`]), ...(p.a ? [at(p.a)] : []), ...(p.b ? [at(p.b)] : []), ...(p.sweep === undefined ? [] : [`sweep ${p.sweep.toFixed(1)}°`])].join(' ')

/** The sheet as the agent reads it; '' when no section was read: levels and draft alone would pass for one, and the
 *  study would not cut its own. Over `max`, whole outlines are left out, the last chosen
 *  first: one without its short arcs does not close, and its rounds are lost. */
export function sheetText(s: { outlines: Outline[]; levels: SheetLevel[]; draft: { pull: V; walls: Wall[] } | null; failed: string[] }, max = SHEET_MAX): string {
  if (!s.outlines.length) return ''
  const lacks = (o: Outline) => (o.missing && (o.missing.more || o.missing.unfitted) ? `. INCOMPLETE: ${[...(o.missing.more ? [`${o.missing.more} shorter outlines not listed`] : []), ...(o.missing.unfitted ? [`${o.missing.unfitted} not fitted`] : [])].join(', ')}` : '')
  const plane = ({ cut, normal, u, v }: Outline) => `${cut.name}: plane ${cut.along === 'L' || cut.along === 'M' ? `${way(normal)}·p` : cut.along} = ${cut.offset}, u ${way(u)}, v ${way(v)}`
  const full = (o: Outline) => `${plane(o)}${lacks(o)}\n${o.chains.map((c) => `  ${c.closed ? 'closed' : 'open'}: ${c.pieces.map(pieceText).join('; ')}`).join('\n')}`
  const text = (kept: number) =>
    [
      ...['Sections, cut and fitted, still open in the app under these names (a sketch can stand on them). Points are the sketch\'s own [u, v]: u and v of a world point are its products with the two directions given. An arc gives its centre, radius, ends and the turn from the first to the second, positive from u towards v.', ...s.outlines.map((o, i) => (i < kept ? full(o) : `${plane(o)}: open, not listed here`))],
      ...(s.failed.length ? [`Not read: ${s.failed.join(', ')}`] : []),
      ...(s.levels.length ? ['Levels (flat tiers seen along a direction, from either side: place along it, σ, area, middle, extent):', ...s.levels.map((l) => `  ${l.along} from ${l.from}: ${f2(l.at)}, σ ${f2(l.sigma)}, ${Math.round(l.area)} mm² about ${at(l.place)}${l.box ? `, from ${at(l.box.min)} to ${at(l.box.max)}` : ''}`)] : []),
      ...(s.draft?.walls.length ? [`Draft of the walls along ${way(s.draft.pull)} (positive: leans open along it):`, ...s.draft.walls.map((w) => `  ${f2(w.deg)}° σ ${f2(w.sigma)}°, faces ${way(w.facing)} at ${at(w.at)}, ${Math.round(w.area)} mm²`)] : []),
    ].join('\n')
  let kept = s.outlines.length
  while (kept > 0 && text(kept).length > max) kept--
  return text(kept)
}
