// SPDX-License-Identifier: AGPL-3.0-only
// The model judged against the job's exit criteria: upstream's review (share
// within tolerance, volume error) plus Eitri's own scan-to-model distances for
// the deviation at the 99th percentile.
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Criteria, Failed, Metrics } from '../../shared/src/journal.ts'
import { evaluate, quantileAbs } from './core/criteria.ts'
import { made } from './mesh-worker.ts'
import { exportModelMesh, reviewModel, scanPoseOf, type ModelReview, type Upstream } from './upstream-adapter/index.ts'

export interface Validation {
  metrics: Metrics
  met: boolean
  failed: Failed[]
  review: ModelReview
}

export async function validate(up: Upstream, o: { jobDir: string; scanPath: string; criteria: Criteria; label: string }): Promise<Validation> {
  const review = await reviewModel(up, o.criteria.tolerance)
  const metrics: Metrics = { bodies: review.bodies, tolerance: o.criteria.tolerance, withinPct: review.withinPct, rms: review.rms, p95: review.p95, volumeErrorPct: review.volumeErrorPct }
  if (review.bodies) {
    const dir = join(o.jobDir, 'validations', o.label)
    mkdirSync(dir, { recursive: true })
    const model = await exportModelMesh(up, join(dir, 'model.stl'))
    if (model) {
      const scanMeshPath = await made(join(o.jobDir, 'scan-mesh.bin'), { kind: 'scan', scanPath: o.scanPath })
      const dev = await made(join(dir, 'deviation.bin'), { kind: 'deviation', scanMeshPath, modelPath: model, pose: await scanPoseOf(up) })
      const b = readFileSync(dev)
      metrics.p99 = quantileAbs(new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4), 0.99)
    }
  }
  return { metrics, review, ...evaluate(metrics, o.criteria) }
}
