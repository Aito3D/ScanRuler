// SPDX-License-Identifier: AGPL-3.0-only
// Wall thickness of a scan: from each vertex, a ray goes into the material and
// the distance to the wall it meets on the other side is the thickness there.
// Pure (Three.js maths only), so it runs in the scan worker and in Node tests.
import { BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'

/** Signed volume of a closed mesh: negative when its triangles wind so that normals point inwards.
 *  Taken from `o` (the mesh's centre): on an open scan the sum depends on that point, and the part's place must not flip it. */
function signedVolume(p: ArrayLike<number>, index: ArrayLike<number>, o: Vector3): number {
  let v = 0
  for (let k = 0; k + 2 < index.length; k += 3) {
    const [a, b, c] = [index[k] * 3, index[k + 1] * 3, index[k + 2] * 3]
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [p[a] - o.x, p[a + 1] - o.y, p[a + 2] - o.z, p[b] - o.x, p[b + 1] - o.y, p[b + 2] - o.z, p[c] - o.x, p[c + 1] - o.y, p[c + 2] - o.z]
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
  }
  return v / 6
}

/** One thickness per vertex, in the mesh's units; NaN where the ray leaves the scan (an open scan, a hole).
 *  `geometry` is indexed; its vertex normals are computed if missing. */
export function wallThickness(geometry: BufferGeometry, bvh?: MeshBVH): Float32Array {
  const steps = thicknessSteps(geometry, bvh)
  for (;;) {
    const r = steps.next()
    if (r.done) return r.value
  }
}

/** wallThickness in steps: it pauses every `chunk` vertices, so the worker can take a newer request in between. */
export function* thicknessSteps(geometry: BufferGeometry, bvh: MeshBVH = new MeshBVH(geometry), chunk = 20000): Generator<void, Float32Array> {
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  const p = geometry.getAttribute('position').array
  const n = geometry.getAttribute('normal').array
  const index = geometry.getIndex()!.array
  geometry.computeBoundingBox()
  // A scan saved inside out has its normals inwards: the rays then go along them, not against.
  const into = signedVolume(p, index, geometry.boundingBox!.getCenter(new Vector3())) < 0 ? 1 : -1
  const near = geometry.boundingBox!.min.distanceTo(geometry.boundingBox!.max) * 1e-6
  const out = new Float32Array(p.length / 3)
  const ray = new Ray()
  const dir = new Vector3()
  for (let i = 0; i < out.length; i++) {
    if (i && i % chunk === 0) yield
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

const sortedReadings = new WeakMap<Float32Array, Float32Array>()

/** What the legend shows of the thickness map: its histogram, the share under `min`, the thinnest wall. */
export function thicknessStats(t: Float32Array, min: number, n = 40): ThicknessStats {
  // Sorted once per map: the minimum changes at each keystroke, the readings do not.
  let ok = sortedReadings.get(t)
  if (!ok) sortedReadings.set(t, (ok = t.filter(Number.isFinite).sort()))
  let under = 0
  for (let hi = ok.length; under < hi; ) {
    const mid = (under + hi) >> 1
    if (ok[mid] < min) under = mid + 1
    else hi = mid
  }
  const top = Math.max(3 * min, ok.length ? ok[Math.floor((ok.length - 1) * 0.95)] : 0)
  const bins = new Array<number>(n).fill(0)
  for (const v of ok) bins[Math.min(n - 1, Math.floor((v / top) * n))]++
  return { thinnest: ok.length ? ok[Math.floor((ok.length - 1) * 0.01)] : null, under, total: ok.length, top, bins }
}
