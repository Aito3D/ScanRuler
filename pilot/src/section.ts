// SPDX-License-Identifier: AGPL-3.0-only
// Where a plane cuts a triangle mesh: the outline the section view draws over
// the scan and the model. Pure, so it runs without a browser.

/** The segments where the plane n·p + c = 0 crosses the mesh, as pairs of points: x0 y0 z0 x1 y1 z1 …
 *  `index` null: every three vertices are a triangle. Coordinates and plane in the same frame. */
export function sectionSegments(positions: ArrayLike<number>, index: ArrayLike<number> | null, normal: [number, number, number], c: number): Float32Array {
  const [nx, ny, nz] = normal
  const nv = positions.length / 3
  // One distance per vertex, not per triangle corner: a scan shares each vertex among about six triangles.
  const d = new Float32Array(nv)
  for (let i = 0; i < nv; i++) d[i] = positions[i * 3] * nx + positions[i * 3 + 1] * ny + positions[i * 3 + 2] * nz + c
  const out: number[] = []
  const at = (a: number, b: number) => {
    const k = d[a] / (d[a] - d[b])
    for (let j = 0; j < 3; j++) out.push(positions[a * 3 + j] + k * (positions[b * 3 + j] - positions[a * 3 + j]))
  }
  const nt = (index ? index.length : nv) / 3
  for (let t = 0; t < nt; t++) {
    const a = index ? index[t * 3] : t * 3
    const b = index ? index[t * 3 + 1] : t * 3 + 1
    const e = index ? index[t * 3 + 2] : t * 3 + 2
    // A vertex on the plane counts as above it, so a cut through a vertex gives one segment, not two.
    const sa = d[a] >= 0
    const sb = d[b] >= 0
    const se = d[e] >= 0
    if (sa === sb && sb === se) continue
    // The lone vertex on its side, and the two edges from it that cross.
    const [p, q, r] = sa === sb ? [e, a, b] : sa === se ? [b, e, a] : [a, b, e]
    at(p, q)
    at(p, r)
  }
  return new Float32Array(out)
}
