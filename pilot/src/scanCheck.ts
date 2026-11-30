// SPDX-License-Identifier: AGPL-3.0-only
// A first look at a scan before it is queued: how many triangles, how big, open
// edges (holes), loose pieces, and a size that suggests the wrong units. Pure,
// so it runs in a worker and in Node tests. Warnings never stop the sending.

export interface ScanCheck {
  triangles: number
  /** Size along X, Y, Z in the file's units (millimetres expected). */
  size: [number, number, number]
  /** Edges with one triangle: the borders of holes. */
  openEdges: number
  /** Edges shared by three triangles or more. */
  nonManifold: number
  /** Pieces not connected to one another. */
  pieces: number
  /** The largest side says the file is likely not in millimetres. */
  units: 'metres' | 'inches' | 'tiny' | 'huge' | null
}

/** The triangles of an STL, binary or ASCII, as x y z ×3 per triangle; null when it is neither. */
export function readStl(buf: ArrayBuffer): Float32Array | null {
  const view = new DataView(buf)
  if (buf.byteLength >= 84) {
    const n = view.getUint32(80, true)
    // Exactly sized; or longer (trailing bytes some exporters add) when the header is not ASCII's "solid".
    const binary = 84 + n * 50 === buf.byteLength || (n > 0 && 84 + n * 50 <= buf.byteLength && new TextDecoder().decode(new Uint8Array(buf, 0, 5)) !== 'solid')
    if (binary) {
      const out = new Float32Array(n * 9)
      for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) out[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true)
      return out
    }
  }
  const text = new TextDecoder().decode(buf)
  if (!/^\s*solid/.test(text)) return null
  const v = [...text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => [Number(m[1]), Number(m[2]), Number(m[3])])
  return v.length && v.length % 9 === 0 && v.every(Number.isFinite) ? new Float32Array(v) : null
}

export function checkTriangles(tri: Float32Array): ScanCheck {
  const nt = tri.length / 9
  // Corners welded where their coordinates are equal: STL repeats each shared vertex exactly.
  const ids = new Map<string, number>()
  const corner = new Uint32Array(nt * 3)
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (let c = 0; c < nt * 3; c++) {
    const [x, y, z] = [tri[c * 3], tri[c * 3 + 1], tri[c * 3 + 2]]
    for (const [j, v] of [x, y, z].entries()) {
      if (v < lo[j]) lo[j] = v
      if (v > hi[j]) hi[j] = v
    }
    const key = `${x},${y},${z}`
    let id = ids.get(key)
    if (id === undefined) ids.set(key, (id = ids.size))
    corner[c] = id
  }
  const nv = ids.size
  const edges = new Map<number, number>()
  const parent = new Uint32Array(nv).map((_, i) => i)
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  for (let t = 0; t < nt; t++)
    for (let k = 0; k < 3; k++) {
      const a = corner[t * 3 + k]
      const b = corner[t * 3 + ((k + 1) % 3)]
      if (a === b) continue
      // a·nv + b stays exact below 2^53: up to ~90 million vertices.
      const key = Math.min(a, b) * nv + Math.max(a, b)
      edges.set(key, (edges.get(key) ?? 0) + 1)
      parent[root(a)] = root(b)
    }
  let openEdges = 0
  let nonManifold = 0
  for (const n of edges.values()) {
    if (n === 1) openEdges++
    else if (n > 2) nonManifold++
  }
  const roots = new Set<number>()
  for (let c = 0; c < nt * 3; c++) roots.add(root(corner[c]))
  const size = (nt ? [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] : [0, 0, 0]) as [number, number, number]
  const largest = Math.max(...size)
  // A part 10 mm to 5 m long reads as millimetres. Under 2 it is most likely metres (0.04: a 40 mm part); from 2 to 10
  // it may be inches, a 51 to 254 mm part (a scan this small in millimetres is rare, so only a suggestion).
  const units = !nt ? null : largest < 0.001 ? 'tiny' : largest < 2 ? 'metres' : largest < 10 ? 'inches' : largest > 5000 ? 'huge' : null
  return { triangles: nt, size, openEdges, nonManifold, pieces: roots.size, units }
}

/** Checks a scan file's bytes; null for a format it cannot read yet. */
export function checkScan(name: string, buf: ArrayBuffer): ScanCheck | null {
  // shortcut: STL only (most scans); PLY and OBJ are sent unchecked, add a reader here when they become common.
  if (!name.toLowerCase().endsWith('.stl')) return null
  const tri = readStl(buf)
  return tri ? checkTriangles(tri) : null
}
