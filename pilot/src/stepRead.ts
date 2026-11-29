// SPDX-License-Identifier: AGPL-3.0-only
// A STEP read with the CAD kernel into what the 3D view draws and measures:
// faces meshed from the exact surfaces, edges from the B-rep's own curves, and
// each face's and edge's exact geometry. Takes the kernel, so it runs in the
// worker and under Node alike.
import type { OcctKernel } from 'occt-wasm'
import type { Geo, Vec } from './measure.ts'

export type Kernel = Awaited<ReturnType<(typeof OcctKernel)['init']>>

export interface StepMeshData {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  /** Edge polylines as line-segment pairs: x0 y0 z0 x1 y1 z1 … */
  edges: Float32Array
  /** Per triangle, its B-rep face in `faceGeo`; per edge segment, its B-rep edge in `edgeGeo`. */
  faceOf: Uint32Array
  edgeOf: Uint32Array
  /** Each face's and edge's exact geometry, for measuring; null where it is none the tools read (a B-spline, a cone…). */
  faceGeo: (Geo | null)[]
  edgeGeo: (Geo | null)[]
}

type Shape = ReturnType<Kernel['importStep']>
// The hash bound the mesh's face and edge groups are tagged with.
const HASH = 2147483647
const v = (p: { x: number; y: number; z: number }): Vec => [p.x, p.y, p.z]

/** A face's surface as the measuring tools read it. */
function faceGeometry(k: Kernel, face: Shape): Geo | null {
  const s = k.surfaceData(face)
  const c = v(k.getSurfaceCenterOfMass(face))
  if (s.kind === 'plane') return { kind: 'plane', p: c, n: v(s.normal) }
  if (s.kind === 'sphere') return { kind: 'sphere', p: v(s.location), r: s.radius }
  if (s.kind === 'cylinder') {
    // The point on the axis level with the face's middle, so a distance drawn from it lands on the part.
    const o = v(s.location)
    const a = v(s.axis)
    const t = (c[0] - o[0]) * a[0] + (c[1] - o[1]) * a[1] + (c[2] - o[2]) * a[2]
    return { kind: 'cylinder', p: [o[0] + a[0] * t, o[1] + a[1] * t, o[2] + a[2] * t], axis: a, r: s.radius }
  }
  return null
}

/** An edge's curve as the measuring tools read it; `ends` are its polyline's first and last points. */
function edgeGeometry(k: Kernel, edge: Shape, ends: [Vec, Vec]): Geo | null {
  const c = k.curveData(edge)
  if (c.kind === 'line') return { kind: 'line', a: ends[0], b: ends[1] }
  if (c.kind === 'circle') return { kind: 'circle', p: v(c.center), axis: v(c.axis), r: c.radius, full: Math.abs(c.last - c.first) > 2 * Math.PI - 1e-6 }
  return null
}

/** Each sub-shape's geometry, in the order of the mesh's groups (matched by their hash), each read once. */
function geometries(k: Kernel, shape: Shape, type: 'face' | 'edge', hashes: Int32Array, read: (s: Shape, group: number) => Geo | null): (Geo | null)[] {
  const subs = k.getSubShapes(shape, type)
  try {
    const byHash = new Map(subs.map((s) => [k.hashCode(s, HASH), s]))
    return Array.from({ length: hashes.length / 3 }, (_, g) => {
      const s = byHash.get(hashes[g * 3 + 2])
      try {
        return s === undefined ? null : read(s, g)
      } catch {
        return null
      }
    })
  } finally {
    for (const s of subs) k.release(s)
  }
}

export function readStep(k: Kernel, step: ArrayBuffer): StepMeshData {
  const shape = k.importStep(step)
  try {
    const b = k.getBoundingBox(shape)
    const diag = Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin)
    // About a five-thousandth of the part's size, never coarser than 0.05 mm: no facet shows at any zoom a person uses.
    const chord = Math.min(0.05, Math.max(0.002, diag / 5000))
    const mesh = k.meshShape(shape, { linearDeflection: chord, angularDeflection: 0.1 })
    // The edges from the mesh's own edge polygons, so they lie exactly on the shaded faces.
    const wire = k.wireframe(shape, { source: 'triangulation', deflection: chord })
    const segs: number[] = []
    const segOf: number[] = []
    const g = wire.edgeGroups
    for (let i = 0; i + 2 < g.length; i += 3) {
      const p = wire.points.subarray(g[i], g[i] + g[i + 1])
      for (let j = 0; j + 5 < p.length; j += 3) {
        segs.push(p[j], p[j + 1], p[j + 2], p[j + 3], p[j + 4], p[j + 5])
        segOf.push(i / 3)
      }
    }
    const fg = mesh.faceGroups ?? new Int32Array(0)
    const faceOf = new Uint32Array(mesh.indices.length / 3)
    // The groups count indices, three to a triangle.
    for (let f = 0; f * 3 < fg.length; f++) faceOf.fill(f, fg[f * 3] / 3, (fg[f * 3] + fg[f * 3 + 1]) / 3)
    const faceGeo = geometries(k, shape, 'face', fg, (s) => faceGeometry(k, s))
    const edgeGeo = geometries(k, shape, 'edge', g, (s, e) => {
      const p = wire.points
      const [a, n] = [g[e * 3], g[e * 3 + 1]]
      return n >= 6 ? edgeGeometry(k, s, [[p[a], p[a + 1], p[a + 2]], [p[a + n - 3], p[a + n - 2], p[a + n - 1]]]) : null
    })
    return { positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, edges: new Float32Array(segs), faceOf, edgeOf: new Uint32Array(segOf), faceGeo, edgeGeo }
  } finally {
    k.release(shape)
  }
}
