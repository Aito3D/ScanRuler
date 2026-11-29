// SPDX-License-Identifier: AGPL-3.0-only
// A torus from a click on a round or from a painted selection, ready to be an
// element. Beyond fit quality the click itself has to lie on the torus and
// face the way its tube does there: a click on the flat beside a round finds
// the round in its patch, and a torus leaning on the flat's first rows passes
// on residual alone — the flat's own normal does not. A spindle torus, tube
// wider than spine, is never taken for a scanned round.

import type { FitSettings, MeshGraph, Torus, TorusFitOutput } from '../types'
import { FitError } from './errors'
import { growTorusRegion, seededFit } from './regionGrow'
import { guidePatch, type FitGuide } from './guide'
import type { AxialWindow } from '../types'
import { requireSelection } from './selection'
import { canonicalTorus, fitTorusClipped, ransacTorus, torusCoverage, torusNormalAlign, torusResidual } from './torus'

export { FitError }

/** The fit as an element: the axis pointing with the region's normals, the
 *  coverage read off the used points. */
function output(g: MeshGraph, t: Torus, fin: { sigma: number; span: number; min: number; max: number; used: Uint32Array }, region: Uint32Array): TorusFitOutput {
  const torus = canonicalTorus(t, g.normals, fin.used)
  const cover = torusCoverage(torus, g.positions, fin.used)
  return {
    kind: 'torus',
    center: [torus.cx, torus.cy, torus.cz],
    axis: [torus.ax, torus.ay, torus.az],
    majorRadius: torus.R,
    minorRadius: torus.r,
    tubeCoverage: cover.tubeDeg,
    spineCoverage: cover.spineDeg,
    sigma: fin.sigma,
    usedPoints: fin.used.length,
    regionSize: region.length,
    formError: fin.span,
    residualMin: fin.min,
    residualMax: fin.max,
    region,
  }
}

/** How far the spine may reach, in scan diagonals: a large shroud or a
 *  bowed panel is a torus whose spine lies well outside the part (R592 on a
 *  part whose diagonal is a fraction of that), while past a few diagonals a
 *  patch curves too little the long way for R to mean anything. */
const TORUS_MAX_R_DIAGS = 5

/** Why a torus is not taken for a scanned round, or null when it may be:
 *  one whose tube is wider than its spine is a spindle, whose two sheets
 *  cross, and a scan of a round never is one; a spine or a tube far larger
 *  than the scan is a surface too flat to place them. */
function implausible(t: Torus, g: MeshGraph): { why: string; size: boolean } | null {
  if (!Number.isFinite(t.R) || !Number.isFinite(t.r) || !(t.r > 0)) return { why: 'no torus', size: false }
  if (!(t.R > t.r * 0.999)) return { why: `R ${round(t.R)} is no larger than r ${round(t.r)} — a spindle, not a round`, size: false }
  const maxR = TORUS_MAX_R_DIAGS * g.bboxDiag
  if (!(t.R < maxR)) return { why: `R ${round(t.R)} is past the limit of ${TORUS_MAX_R_DIAGS} × the scan's diagonal (${round(maxR)} mm) — the surface bends too little the long way to place the spine; fit a cylinder or a B-spline surface`, size: true } // units-ok: built in the worker, which holds no display units
  if (!(t.r < 0.5 * g.bboxDiag)) return { why: `r ${round(t.r)} is past the limit of half the scan's diagonal (${round(0.5 * g.bboxDiag)} mm)`, size: true } // units-ok: built in the worker, which holds no display units
  return null
}

const round = (x: number) => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 100) / 100)

/** Whether the clicked vertices lie on the torus and face with it. */
function onIt(g: MeshGraph, seeds: number[], t: Torus, sigma: number): boolean {
  const band = Math.max(3 * sigma, 0.02 * t.r)
  for (const v of seeds) {
    const j = v * 3
    const x = g.positions[j], y = g.positions[j + 1], z = g.positions[j + 2]
    if (Math.abs(torusResidual(t, x, y, z)) > band) return false
    if (torusNormalAlign(t, x, y, z, g.normals[j], g.normals[j + 1], g.normals[j + 2]) < SEED_COS_MAX) return false
  }
  return true
}

/** The seed's normal may lean this far from the tube's — a scan's normals
 *  scatter, and the grow allows the same. */
const SEED_COS_MAX = Math.cos((32 * Math.PI) / 180)

/** Full auto-fit pipeline from a single click on a round: a local patch,
 *  the robust torus estimate on it, model-guided growing across the whole
 *  round, the clipped best fit. The patch grows when the local
 *  neighbourhood is too small or too flat to place the spine. */
export function fitTorusFromSeed(g: MeshGraph, seeds: number[], settings: FitSettings, _window?: AxialWindow, guide?: FitGuide): TorusFitOutput {
  // A torus takes a box alone of the guide.
  const within = guide?.within ? { within: guide.within } : undefined
  // The last torus turned down for its size, to name the limit in the
  // refusal.
  let refused = null as string | null
  const plausible = (t: Torus) => {
    const no = implausible(t, g)
    if (no?.size) refused = no.why
    return !no
  }
  const fit = seededFit(g, seeds, {
    estimate: (patch, seed) => {
      const cand = ransacTorus(g.positions, g.normals, within ? guidePatch(g, patch, within) : patch, { seed })
      return cand && plausible(cand.torus) ? cand : null
    },
    grow: (cand) => growTorusRegion(g, within ? cand.inliers : seeds, cand.torus, cand.sigma, cand.inliers.length, within),
    finish: (grown) => {
      const fin = fitTorusClipped(g.positions, grown.region, settings.sigma, grown.model)
      if (!fin || !plausible(fin.torus)) return null
      // Noisier than a few percent of the tube radius it is not the round
      // the click was on — a flat, a cylinder, a corner.
      if (fin.sigma > 0.05 * fin.torus.r) return null
      // And the click itself has to lie on it, facing the way the tube faces
      // there: a click on the flat beside a round finds the round in its
      // patch and a torus that leans on the flat's first rows, which the
      // residual alone lets through — the flat's own normal does not.
      if (!onIt(g, seeds, fin.torus, fin.sigma)) return null
      return output(g, fin.torus, fin, grown.region)
    },
  })
  if (fit) return fit
  if (refused) throw new FitError(`Couldn't fit a torus at this point: the one found was turned down — ${refused}.`)
  throw new FitError("Couldn't fit a torus at this point — try clicking on the middle of a round or a bend.")
}

/** Best-fit torus on a hand-painted selection: the marked points as given,
 *  the robust estimate on them for a start, then the clipped fit. */
export function fitTorusOnSelection(g: MeshGraph, selection: Uint32Array, settings: FitSettings): TorusFitOutput {
  requireSelection(selection, 'round')
  const cand = ransacTorus(g.positions, g.normals, selection, { seed: selection[0] ?? 1 })
  const fin = cand ? fitTorusClipped(g.positions, selection, settings.sigma, cand.torus) : null
  const no = fin ? implausible(fin.torus, g) : null
  if (no?.size) throw new FitError(`Couldn't fit a torus to the marked surface: ${no.why}.`)
  if (!fin || no) {
    throw new FitError("Couldn't fit a torus to the marked surface — it has to curve two ways, like a fillet's round or a bend. Mark more of it.")
  }
  return output(g, fin.torus, fin, selection)
}
