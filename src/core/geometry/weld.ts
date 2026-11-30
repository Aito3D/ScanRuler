// SPDX-License-Identifier: AGPL-3.0-only
/** Each vertex's welded id: vertices with the same exact float bits are one,
 *  −0 read as 0, through an open-addressing table (binary STL repeats
 *  vertices bit-identically). Ids are given in the order vertices are first
 *  seen, and `first` names, per id, the vertex it was first seen as. */
export function weldIds(
  positions: Float32Array,
  onProgress?: (text: string) => void,
): { id: Uint32Array; first: Uint32Array; count: number } {
  const n = Math.floor(positions.length / 3)
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, n * 3)
  // −0.0 and 0.0 are one coordinate with two bit patterns; compared raw
  // they did not weld, and left a crack along the plane through zero
  // (issue 34). Both are taken as +0.
  const bit = (i: number) => (bits[i] === NEG_ZERO ? 0 : bits[i])
  let cap = 16
  while (cap < n * 2) cap <<= 1
  const mask = cap - 1
  const table = new Int32Array(cap).fill(-1)
  const first = new Uint32Array(n)
  const id = new Uint32Array(n)
  let count = 0
  for (let v = 0; v < n; v++) {
    const bx = bit(3 * v)
    const by = bit(3 * v + 1)
    const bz = bit(3 * v + 2)
    let h = hash3(bx, by, bz) & mask
    for (;;) {
      const slot = table[h]
      if (slot === -1) {
        table[h] = count
        first[count] = v
        id[v] = count++
        break
      }
      const w = first[slot]
      if (bit(3 * w) === bx && bit(3 * w + 1) === by && bit(3 * w + 2) === bz) {
        id[v] = slot
        break
      }
      h = (h + 1) & mask
    }
    if (onProgress && (v & 0x1fffff) === 0 && v > 0) {
      onProgress(`Merging vertices… ${Math.round((v / n) * 100)}%`)
    }
  }
  return { id, first: first.subarray(0, count), count }
}

/** Merge duplicated vertices of an STL triangle soup into an indexed mesh. */
export function weldTriangleSoup(
  soup: Float32Array,
  onProgress?: (text: string) => void,
): { positions: Float32Array; indices: Uint32Array } {
  const { id, first, count } = weldIds(soup, onProgress)
  const positions = new Float32Array(count * 3)
  for (let v = 0; v < count; v++) {
    const j = first[v] * 3
    // + 0 turns −0 into +0, so the bits kept match the ones compared.
    positions[v * 3] = soup[j] + 0
    positions[v * 3 + 1] = soup[j + 1] + 0
    positions[v * 3 + 2] = soup[j + 2] + 0
  }
  return { positions, indices: id }
}

/** A part's mesh with coincident vertices made one: the vertices kept, and
 *  for each triangle that still has three distinct corners the three kept
 *  vertices; `first` names, per kept vertex, the vertex of the part it was
 *  first seen as (where its colour is read). */
export function weldExact(positions: Float32Array, indices: Uint32Array | Uint16Array | null): { vertices: Float32Array; triangles: Uint32Array; first: Uint32Array } {
  const count = positions.length / 3
  const { id: map, first } = weldIds(positions)
  const vertices = new Float32Array(first.length * 3)
  for (let v = 0; v < first.length; v++) {
    vertices[v * 3] = positions[first[v] * 3]
    vertices[v * 3 + 1] = positions[first[v] * 3 + 1]
    vertices[v * 3 + 2] = positions[first[v] * 3 + 2]
  }
  const corners = indices ? indices.length - (indices.length % 3) : count - (count % 3)
  const triangles = new Uint32Array(corners)
  let n = 0
  for (let t = 0; t < corners; t += 3) {
    const a = map[indices ? indices[t] : t]
    const b = map[indices ? indices[t + 1] : t + 1]
    const c = map[indices ? indices[t + 2] : t + 2]
    if (a === b || b === c || a === c) continue
    triangles[n++] = a
    triangles[n++] = b
    triangles[n++] = c
  }
  return { vertices, triangles: triangles.slice(0, n), first: first.slice() }
}

/** The bit pattern of −0.0 as a float32. */
const NEG_ZERO = 0x80000000

function hash3(a: number, b: number, c: number): number {
  let h = Math.imul(a, 0x9e3779b1)
  h ^= b
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h ^= c
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

/** Drop triangles that reference the same vertex twice (zero-area after welding). */
export function filterDegenerateTriangles(indices: Uint32Array): Uint32Array {
  let write = 0
  const out = new Uint32Array(indices.length)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]
    const b = indices[t + 1]
    const c = indices[t + 2]
    if (a === b || b === c || a === c) continue
    out[write] = a
    out[write + 1] = b
    out[write + 2] = c
    write += 3
  }
  return out.slice(0, write)
}
