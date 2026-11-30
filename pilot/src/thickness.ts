// SPDX-License-Identifier: AGPL-3.0-only
// Wall thickness of a scan: from each vertex, a ray goes into the material and
// the distance to the wall it meets on the other side is the thickness there.
// Pure (Three.js maths only), so it runs in the scan worker and in Node tests.
import { BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'

/** Signed volume of a closed mesh: negative when its triangles wind so that normals point inwards. */
function signedVolume(p: ArrayLike<number>, index: ArrayLike<number>): number {
  let v = 0
  for (let k = 0; k + 2 < index.length; k += 3) {
    const [a, b, c] = [index[k] * 3, index[k + 1] * 3, index[k + 2] * 3]
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return v / 6
}

/** One thickness per vertex, in the mesh's units; NaN where the ray leaves the scan (an open scan, a hole).
 *  `geometry` is indexed; its vertex normals are computed if missing. */
export function wallThickness(geometry: BufferGeometry, bvh: MeshBVH = new MeshBVH(geometry)): Float32Array {
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  const p = geometry.getAttribute('position').array
  const n = geometry.getAttribute('normal').array
  const index = geometry.getIndex()!.array
  // A scan saved inside out has its normals inwards: the rays then go along them, not against.
  const into = signedVolume(p, index) < 0 ? 1 : -1
  geometry.computeBoundingBox()
  const near = geometry.boundingBox!.min.distanceTo(geometry.boundingBox!.max) * 1e-6
  const out = new Float32Array(p.length / 3)
  const ray = new Ray()
  const dir = new Vector3()
  for (let i = 0; i < out.length; i++) {
    dir.set(n[i * 3] * into, n[i * 3 + 1] * into, n[i * 3 + 2] * into)
    if (dir.lengthSq() === 0) {
      out[i] = NaN
      continue
    }
    ray.origin.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2])
    ray.direction.copy(dir).normalize()
    // `near` skips the triangles around the vertex itself.
    const hit = bvh.raycastFirst(ray, DoubleSide, near)
    out[i] = hit ? hit.distance : NaN
  }
  return out
}

export interface ThicknessStats {
  /** The 1st percentile: a scan's very thinnest reading is a fold or a sliver, not a wall. */
  thinnest: number | null
  under: number
  total: number
  /** The scale's end: the 95th percentile, and never short of 3 × min, so the walls spread over the bar
   *  instead of piling up at its end when the minimum is set low. */
  top: number
  /** Readings counted over 0 … top; thicker ones in the last bin. */
  bins: number[]
}

/** What the legend shows of the thickness map: its histogram, the share under `min`, the thinnest wall. */
export function thicknessStats(t: Float32Array, min: number, n = 40): ThicknessStats {
  const ok = t.filter(Number.isFinite).sort()
  let under = 0
  while (under < ok.length && ok[under] < min) under++
  const top = Math.max(3 * min, ok.length ? ok[Math.floor((ok.length - 1) * 0.95)] : 0)
  const bins = new Array<number>(n).fill(0)
  for (const v of ok) bins[Math.min(n - 1, Math.floor((v / top) * n))]++
  return { thinnest: ok.length ? ok[Math.floor((ok.length - 1) * 0.01)] : null, under, total: ok.length, top, bins }
}
