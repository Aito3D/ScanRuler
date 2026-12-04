// SPDX-License-Identifier: AGPL-3.0-only
// The exit criteria: whether a model is good enough to be `done`.
import type { Criteria, Failed, Metrics } from '../../../shared/src/journal.ts'

/** How far from a scan vertex the model is looked for, mm (mesh.ts): further reads NaN. */
export const DEVIATION_REACH = 5

/** |d| at quantile q (0..1). A NaN reading (the model beyond reach of that scan point) counts as infinitely far:
 *  dropping it would let an unmodelled boss read as a small deviation. */
export function quantileAbs(d: Float32Array, q: number): number | undefined {
  // A typed copy and its numeric sort: a JS array of every vertex with a comparator is many times slower and larger.
  const a = Float32Array.from(d, (v) => (Number.isNaN(v) ? Infinity : Math.abs(v))).sort()
  return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : undefined
}

/** A missing reading fails its criterion: an exit is never granted on what was not measured. */
export function evaluate(m: Metrics, c: Criteria): { met: boolean; failed: Failed[] } {
  const failed: Failed[] = []
  if (!m.bodies) failed.push({ criterion: 'bodies', value: m.bodies ?? 0, limit: 1 })
  if (m.withinPct === undefined || m.withinPct < c.minWithinPct) failed.push({ criterion: 'within', value: m.withinPct ?? null, limit: c.minWithinPct })
  if (m.p99 === undefined || m.p99 > c.maxDeviation) failed.push({ criterion: 'deviation', value: m.p99 ?? null, limit: c.maxDeviation })
  if (m.volumeErrorPct === undefined || m.volumeErrorPct > c.maxVolumeErrorPct) failed.push({ criterion: 'volume', value: m.volumeErrorPct ?? null, limit: c.maxVolumeErrorPct })
  // Not failed when unread: an older journal has no such reading.
  if (m.worstPlace !== undefined && m.worstPlace > c.maxDeviation) failed.push({ criterion: 'place', value: m.worstPlace, limit: c.maxDeviation })
  // Read off the exported STEP, so judged only once there is one. The plan has no multi-part case: a job is one part.
  if (m.stepOk === false) failed.push({ criterion: 'step', value: 0, limit: 1 })
  if (m.stepParts !== undefined && m.stepParts !== 1) failed.push({ criterion: 'parts', value: m.stepParts, limit: 1 })
  return { met: failed.length === 0, failed }
}

/** The least material a place must hold to fail a part, mm³: a cube two maximum deviations wide (8 mm³ on a cast
 *  part, 1.7 on a printed one). 14 real runs failed on the place criterion alone, at up to 97 % within, on spots of
 *  1 to 3 mm³ (scan defects); a small through hole not made is still well above.
 *  shortcut: one formula for every profile, retune it with regress --compare if real holes slip under it. */
export const minPlaceMm3 = (maxDeviation: number) => (2 * maxDeviation) ** 3
/** Whether a place is large enough to be held against the model (no volume read: held). */
export const placeCounts = (p: { mm3?: number }, maxDeviation: number) => p.mm3 === undefined || p.mm3 >= minPlaceMm3(maxDeviation)

/** Whether every place still held over the limit is one the agent explains (the scan or this one part is not the
 *  design there): a correction pass then has nothing to model. On real jobs such passes changed no geometry, or bent
 *  the design toward the defect, at $1 to $10 each. */
export function onlyExplainedLeft(held: { mm3?: number; maxDepth?: number; at?: number[] }[], explained: { at?: number[] }[] | undefined, maxDeviation: number): boolean {
  const over = held.filter((p) => (p.maxDepth === undefined || p.maxDepth > maxDeviation) && placeCounts(p, maxDeviation))
  return over.length > 0 && over.every((p) => p.at && explained?.some((x) => String(x.at) === String(p.at)))
}

/** Which scan vertices (scan frame, posed as upstream aligned it) lie outside every box of the part frame. */
export function outsideBoxes(scan: Float32Array, pose: { r: number[]; t: number[] } | null, boxes: { min: number[]; max: number[] }[]): Uint8Array {
  const keep = new Uint8Array(scan.length / 3)
  for (let i = 0; i < keep.length; i++) {
    const s = [scan[3 * i], scan[3 * i + 1], scan[3 * i + 2]]
    const p = pose ? [0, 1, 2].map((k) => pose.r[3 * k] * s[0] + pose.r[3 * k + 1] * s[1] + pose.r[3 * k + 2] * s[2] + pose.t[k]) : s
    keep[i] = boxes.some((b) => p.every((v, k) => v >= b.min[k] && v <= b.max[k])) ? 0 : 1
  }
  return keep
}

/** The share within and the deviations read where the model is held to the scan: the vertices inside excused places
 *  are left out (a logo the brief says to omit held half a part's vertices, and no model could meet the criteria).
 *  `withinPct` stays upstream's reading, less those vertices as Eitri's own map counts them. */
export function leaveOut(d: Float32Array, keep: Uint8Array, tolerance: number, withinPct?: number): { d: Float32Array; withinPct?: number } {
  const kept = d.filter((_, i) => keep[i] === 1)
  if (!kept.length || kept.length === d.length) return { d, withinPct }
  const within = (a: Float32Array) => a.reduce((n, v) => n + (Math.abs(v) <= tolerance ? 1 : 0), 0)
  const less = withinPct === undefined ? undefined : (((withinPct / 100) * d.length - (within(d) - within(kept))) / kept.length) * 100
  return { d: kept, withinPct: less === undefined ? undefined : Math.round(Math.min(100, Math.max(0, less)) * 100) / 100 }
}

/** Whether an agent pass moved the model enough to be worth another: on 29 real jobs the passes after the first
 *  gained under a point of the share within 9 times in 10, each ~4 min and ~3 M tokens of context. */
export function passGained(before: Metrics, after: Metrics, failing?: Failed['criterion'][]): boolean {
  const tenthLess = (b?: number, a?: number) => b !== undefined && a !== undefined && a <= b * 0.9
  // `failing`: only the measures of those criteria count. On 57 real passes the worst place or the volume moved a
  // tenth by chance while the criterion that failed stood still, and another pass followed (40 gained under a point).
  const counts = (c: Failed['criterion']) => !failing || failing.includes(c)
  return (
    (counts('within') && (after.withinPct ?? 0) - (before.withinPct ?? 0) >= 1) ||
    (counts('deviation') && tenthLess(before.p99, after.p99)) ||
    (counts('place') && tenthLess(before.worstPlace, after.worstPlace)) ||
    (counts('volume') && tenthLess(before.volumeErrorPct, after.volumeErrorPct))
  )
}

/** Checkpoints in a row without gain on the best before the agent is told to hand over: on real sessions the best
 *  model was reached at the median 82 % of the time, a third of them then flat for their last half. */
export const STALL_CHECKPOINTS = 3

/** Flat checkpoints after which the agent may only hand over: told at STALL_CHECKPOINTS, it could go on (27 % of the
 *  turns of 32 real jobs came after the model had stopped gaining; one reached its best at turn 23 of 141). */
export const STALL_HAND_OVER = 2 * STALL_CHECKPOINTS

/** Points of the share within under its limit past which correction passes are not tried. */
export const FAR_FROM_LIMIT_PCT = 5
export const farFromLimit = (m: Metrics, c: Criteria) => m.withinPct !== undefined && c.minWithinPct - m.withinPct > FAR_FROM_LIMIT_PCT

/** Counts the checkpoints since the model last gained on the best one so far (passGained); returns that count. */
export function trackStall(s: { best?: Metrics; since: number }, m: Metrics): number {
  if (!s.best || passGained(s.best, m)) Object.assign(s, { best: m, since: 0 })
  else s.since++
  return s.since
}

/** Of two models of the same part, whether `a` is the better: the one that meets the criteria, else the larger share within. */
export const betterModel = (a: { met: boolean; metrics: Metrics }, b: { met: boolean; metrics: Metrics }) =>
  a.met !== b.met ? a.met : (a.metrics.withinPct ?? -1) > (b.metrics.withinPct ?? -1)

type V3 = number[]
export interface ReviewPlace { kind: string; mm3?: number; maxDepth?: number; maker: string | null; at?: V3; box?: { min: V3; max: V3 } }
/** Why the model may differ from the scan on purpose, in the part frame. */
export interface Excuses {
  /** Where the person left a note (region notes), and the features notes name. */
  regions: { point: V3; radius: number; why: string }[]
  features: { feature: string; why: string }[]
  /** Places the agent kept on purpose at hand-over: a broken or unscanned part restored. */
  deliberate: { at: V3; why: string }[]
  /** Places the agent says are off because the scan or this one part is not the design there: named, never excused. */
  explained?: { at: V3; why: string }[]
}
/** How far from a place's box a deliberate point may lie, mm: the agent names the place by a point read off the review. */
const DELIBERATE_SLACK = 2

const boxGap = (p: V3, b: { min: V3; max: V3 }) => Math.hypot(...[0, 1, 2].map((i) => Math.max(b.min[i] - p[i], 0, p[i] - b.max[i])))
/** How far the box's furthest corner lies from p: within a region's radius, the whole place lies in the region. */
const boxReach = (p: V3, b: { min: V3; max: V3 }) => Math.hypot(...[0, 1, 2].map((i) => Math.max(Math.abs(b.min[i] - p[i]), Math.abs(b.max[i] - p[i]))))

/** Splits the review's places into those held against the model and those it differs on by the
 *  person's word (a note there) or by restoring what the scan lacks (an excess place the agent kept
 *  on purpose). The agent alone never excuses missing material. */
export function excusePlaces(places: ReviewPlace[], e: Excuses): { held: ReviewPlace[]; excused: (ReviewPlace & { why: string })[]; explained: (ReviewPlace & { why: string })[] } {
  const held: ReviewPlace[] = []
  const excused: (ReviewPlace & { why: string })[] = []
  for (const p of places) {
    const box = p.box ?? (p.at ? { min: p.at, max: p.at } : null)
    const why =
      // A note excuses what lies inside its region, not a large place that merely reaches into it.
      (box && e.regions.find((r) => boxReach(r.point, box) <= r.radius)?.why) ||
      (p.maker && e.features.find((f) => f.feature === p.maker)?.why) ||
      (box && p.kind === 'excess' && e.deliberate.find((d) => boxGap(d.at, box) <= DELIBERATE_SLACK)?.why)
    if (why) excused.push({ ...p, why })
    else held.push(p)
  }
  // Still held: the agent's own reading of a place does not move the verdict, it is set beside it for the person.
  const explained = held.flatMap((p) => {
    const box = p.box ?? (p.at ? { min: p.at, max: p.at } : null)
    const why = box && e.explained?.find((x) => boxGap(x.at, box) <= DELIBERATE_SLACK)?.why
    return why ? [{ ...p, why }] : []
  })
  return { held, excused, explained }
}
