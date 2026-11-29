// SPDX-License-Identifier: AGPL-3.0-only
// Numeric auto-correction, no LLM: the features fitting the scan worst have
// their numbers fitted to it again, one at a time; a change is kept only when
// the model fits better, otherwise it is undone through the undo history.
import type { Metrics } from '../../shared/src/journal.ts'
import type { Journal } from './journal.ts'
import { historyMark, historyRestore, refitFeature, reviewModel, type ModelReview, type Upstream } from './upstream-adapter/index.ts'

/** How many features one pass tries. */
const TRIES = 5

const metricsOf = (r: ModelReview): Metrics => ({ bodies: r.bodies, withinPct: r.withinPct, rms: r.rms, p95: r.p95, volumeErrorPct: r.volumeErrorPct })

/** Better: clearly more of the scan within tolerance, and no more material wrong. */
export const fitsBetter = (before: Metrics, after: Metrics) =>
  (after.withinPct ?? 0) >= (before.withinPct ?? 0) + 0.5 && (after.volumeErrorPct ?? Infinity) <= (before.volumeErrorPct ?? Infinity) + 0.2

/** Returns how many changes were kept. */
export async function numericCorrection(up: Upstream, journal: Journal, review: ModelReview, tolerance: number): Promise<number> {
  let before = metricsOf(review)
  let kept = 0
  for (const worst of review.byFeature.slice(0, TRIES)) {
    const feature = review.features.find((f) => f.name === worst.name)
    if (!feature) continue
    const mark = await historyMark(up)
    if (!(await refitFeature(up, feature))) continue
    const after = metricsOf(await reviewModel(up, tolerance))
    const better = fitsBetter(before, after)
    journal.append('correction.tried', { feature: feature.name, how: 'refit', before, after, kept: better })
    if (better) {
      before = after
      kept++
    } else await historyRestore(up, mark)
  }
  return kept
}
