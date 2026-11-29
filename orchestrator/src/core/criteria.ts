// SPDX-License-Identifier: AGPL-3.0-only
// The exit criteria: whether a model is good enough to be `done`.
import type { Criteria, Failed, Metrics } from '../../../shared/src/journal.ts'

/** |d| at quantile q (0..1) over the readings that are numbers. */
export function quantileAbs(d: Float32Array, q: number): number | undefined {
  const a = Array.from(d, Math.abs).filter(Number.isFinite).sort((x, y) => x - y)
  return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : undefined
}

/** A missing reading fails its criterion: an exit is never granted on what was not measured. */
export function evaluate(m: Metrics, c: Criteria): { met: boolean; failed: Failed[] } {
  const failed: Failed[] = []
  if (!m.bodies) failed.push({ criterion: 'bodies', value: m.bodies ?? 0, limit: 1 })
  if (m.withinPct === undefined || m.withinPct < c.minWithinPct) failed.push({ criterion: 'within', value: m.withinPct ?? null, limit: c.minWithinPct })
  if (m.p99 === undefined || m.p99 > c.maxDeviation) failed.push({ criterion: 'deviation', value: m.p99 ?? null, limit: c.maxDeviation })
  if (m.volumeErrorPct === undefined || m.volumeErrorPct > c.maxVolumeErrorPct) failed.push({ criterion: 'volume', value: m.volumeErrorPct ?? null, limit: c.maxVolumeErrorPct })
  return { met: failed.length === 0, failed }
}
