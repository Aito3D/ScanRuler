// SPDX-License-Identifier: AGPL-3.0-only
// The scan's regions as Eitri types them: upstream cuts the scan into flat regions and joins the strips of a round
// surface into runs; here a run is told a cone, a sphere or a torus from the fits upstream made of it, or freeform.
// Pure: the fits come in already made (the adapter asks for them).
import type { ScanRegion } from '../../../shared/src/journal.ts'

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
