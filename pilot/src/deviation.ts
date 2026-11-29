// SPDX-License-Identifier: AGPL-3.0-only
// Readings of a deviation map (one signed distance per scan vertex, NaN where
// none): its histogram and its worst places. Pure, so it runs without a browser.

export interface Histogram {
  /** Counts per bin over [-range, +range]; values beyond go into the end bins. */
  bins: number[]
  range: number
  /** Vertices with a reading, and those within ±tolerance. */
  total: number
  within: number
}

export function histogram(d: Float32Array, range: number, tolerance: number, n = 40): Histogram {
  const bins = new Array<number>(n).fill(0)
  let total = 0
  let within = 0
  for (const v of d) {
    if (!Number.isFinite(v)) continue
    total++
    if (Math.abs(v) <= tolerance) within++
    const i = Math.floor(((v + range) / (2 * range)) * n)
    bins[Math.max(0, Math.min(n - 1, i))]++
  }
  return { bins, range, total, within }
}

export interface Hotspot {
  /** The worst vertex of the place, in the scan file's coordinates. */
  point: [number, number, number]
  /** Its signed deviation, mm. */
  d: number
  /** Out-of-tolerance vertices gathered into it. */
  count: number
}

/** The `max` worst places out of tolerance: the worst vertex left, and every
 *  out-of-tolerance vertex within `radius` of it, until none is left.
 *  shortcut: O(out × max), fine for a few hundred thousand vertices; a grid would be needed beyond. */
export function hotspots(d: Float32Array, positions: ArrayLike<number>, tolerance: number, radius: number, max = 5): Hotspot[] {
  const out: number[] = []
  for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > tolerance) out.push(i)
  out.sort((a, b) => Math.abs(d[b]) - Math.abs(d[a]))
  const taken = new Uint8Array(d.length)
  const r2 = radius * radius
  const found: Hotspot[] = []
  for (const i of out) {
    if (found.length >= max) break
    if (taken[i]) continue
    const [x, y, z] = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]
    let count = 0
    for (const j of out) {
      if (taken[j]) continue
      const dx = positions[j * 3] - x
      const dy = positions[j * 3 + 1] - y
      const dz = positions[j * 3 + 2] - z
      if (dx * dx + dy * dy + dz * dz <= r2) {
        taken[j] = 1
        count++
      }
    }
    found.push({ point: [x, y, z], d: d[i], count })
  }
  return found
}

/** Per vertex, how much closer the model came to the scan from `ref` to `d`:
 *  negative is better, positive worse, NaN where either has no reading. */
export function change(d: Float32Array, ref: Float32Array): Float32Array {
  const c = new Float32Array(d.length)
  for (let i = 0; i < d.length; i++) c[i] = Math.abs(d[i]) - Math.abs(ref[i])
  return c
}
