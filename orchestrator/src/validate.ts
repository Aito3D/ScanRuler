// SPDX-License-Identifier: AGPL-3.0-only
// The model judged against the job's exit criteria: upstream's review (share
// within tolerance, volume error) plus Eitri's own scan-to-model distances for
// the deviation at the 99th percentile.
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Criteria, Failed, Metrics } from '../../shared/src/journal.ts'
import { DEVIATION_REACH, evaluate, excusePlaces, leaveOut, outsideBoxes, placeCounts, quantileAbs, type Excuses } from './core/criteria.ts'
import { decodeMesh } from './mesh.ts'
import { made } from './mesh-worker.ts'
import { exportModelMesh, reviewModel, scanPoseOf, type ModelReview, type Upstream } from './upstream-adapter/index.ts'

export interface Validation {
  metrics: Metrics
  met: boolean
  failed: Failed[]
  review: ModelReview
}

/** `review`: one just made of this very model at this tolerance (finish_job's), used in place of a second. */
export async function validate(up: Upstream, o: { jobDir: string; scanPath: string; criteria: Criteria; label: string; excuses?: Excuses; review?: ModelReview }): Promise<Validation> {
  const review = o.review ?? (await reviewModel(up, o.criteria.tolerance))
  const metrics: Metrics = { bodies: review.bodies, tolerance: o.criteria.tolerance, withinPct: review.withinPct, rms: review.rms, p95: review.p95, volumeErrorPct: review.volumeErrorPct }
  // Places the plan marks inferred (restored where the scan saw nothing) are already left out by upstream;
  // the ones the person asked for are left out here, or no correction pass could ever meet the criteria.
  const { held, excused, explained } = o.excuses ? excusePlaces(review.places, o.excuses) : { held: review.places, excused: [], explained: [] }
  review.places = held
  if (explained.length) metrics.explained = explained.map((p) => ({ kind: p.kind, mm3: p.mm3, maxDepth: p.maxDepth, at: p.at, why: p.why }))
  if (review.bodies) metrics.worstPlace = Math.max(0, ...held.filter((p) => placeCounts(p, o.criteria.maxDeviation)).map((p) => p.maxDepth ?? 0))
  // Deep but too small to fail the part: said in the report with the excused ones, for the person to check.
  const small = held.filter((p) => !placeCounts(p, o.criteria.maxDeviation) && (p.maxDepth ?? 0) > o.criteria.maxDeviation).map((p) => ({ ...p, why: 'too small to fail the part: check it' }))
  if (excused.length || small.length) {
    metrics.excused = [...excused, ...small].map((p) => ({ kind: p.kind, mm3: p.mm3, maxDepth: p.maxDepth, at: p.at, why: p.why }))
    const v = review.modelVolumeMm3
    // shortcut: a place's mm³ may be the map's rather than the volume compare's, so the cut is capped at zero.
    if (v && metrics.volumeErrorPct !== undefined) metrics.volumeErrorPct = Math.max(0, metrics.volumeErrorPct - (100 * excused.reduce((s, p) => s + (p.mm3 ?? 0), 0)) / v)
  }
  if (review.bodies) {
    const dir = join(o.jobDir, 'validations', o.label)
    mkdirSync(dir, { recursive: true })
    const model = await exportModelMesh(up, join(dir, 'model.stl'))
    if (model) {
      try {
        const scanMeshPath = await made(join(o.jobDir, 'scan-mesh.bin'), { kind: 'scan', scanPath: o.scanPath })
        const pose = await scanPoseOf(up)
        const dev = await made(join(dir, 'deviation.bin'), { kind: 'deviation', scanMeshPath, modelPath: model, pose })
        const b = readFileSync(dev)
        const boxes = excused.flatMap((p) => (p.box ? [p.box] : []))
        const all = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
        const read = boxes.length ? leaveOut(all, outsideBoxes(decodeMesh(readFileSync(scanMeshPath)).positions, pose, boxes), o.criteria.tolerance, metrics.withinPct) : { d: all, withinPct: metrics.withinPct }
        metrics.withinPct = read.withinPct
        metrics.p99 = quantileAbs(read.d, 0.99)
        // Read once: kept, 82 runs held 7 GB of them.
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // A scan or a model Eitri cannot measure: the deviation stays unread, so its criterion fails (needs review), not the job.
      }
    }
  }
  const verdict = evaluate(metrics, o.criteria)
  // JSON has no Infinity: a p99 beyond reach is journalled as the reach, the least it is (judged above as infinite).
  if (metrics.p99 === Infinity) {
    metrics.p99 = DEVIATION_REACH
    for (const f of verdict.failed) if (f.criterion === 'deviation') f.value = DEVIATION_REACH
  }
  return { metrics, review, ...verdict }
}
