// SPDX-License-Identifier: AGPL-3.0-only
// How the Mesh Tools panel writes its numbers: lengths in the display units,
// counts, and a share of the scan.

import { fmtLen, lengthInputText, unitWord, type DisplayUnits } from '../../../src/core/units'
import { HELD_SHARE } from '../core/reduce'

/** A setting's length as its field shows it — "5 mm", "0.2 in" — with no
 *  decimals added, so a sentence repeats the figure typed. Held in mm. */
export const typedLen = (mm: number, units: DisplayUnits = 'mm') => `${lengthInputText(mm, units)} ${unitWord(units)}`

/** A worker's message in `units`: the worker writes its lengths "<n> mm", the
 *  agent's answer as it stands, and only the screen wants them otherwise. */
export const inUnits = (text: string, units: DisplayUnits = 'mm') =>
  units === 'mm'
    ? text
    : // units-ok: matches the worker's millimetres to put them in the display units
      text.replace(/(\d+(?:\.(\d+))?) mm\b/g, (_, n: string, decimals = '') => fmtLen(Number(n), units, Math.max(2, decimals.length)))

export const count = (n: number) => n.toLocaleString('en-US')

export const SHARE = `${(HELD_SHARE * 100).toFixed(1)} %`
