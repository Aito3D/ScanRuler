// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic scans of known parts, for when no real scan is in fixtures/: dense
// tessellations of simple solids with a little noise, so plane and cylinder
// fits behave as they do on a scanner's mesh.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Vec3 = [number, number, number]
export type Tri = [Vec3, Vec3, Vec3]

export interface Fixture {
  name: string
  /** What the part is, in nominal mm, for a test or a person to check against. */
  nominal: string
  tris: Tri[]
}

/** Noise from the vertex's own position, so a vertex shared by several
 *  triangles moves the same way in each and the mesh stays watertight. */
function jitter(p: Vec3, amplitude: number): Vec3 {
  const key = p.map((v) => Math.round(v * 1e5)).join(',')
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  const r = (k: number) => (((Math.imul(h, 2654435761 + k * 40503) >>> 0) / 2 ** 32) * 2 - 1) * amplitude
  return [p[0] + r(1), p[1] + r(2), p[2] + r(3)]
}

const noisy = (tris: Tri[], amplitude: number): Tri[] => tris.map((t) => t.map((p) => jitter(p, amplitude)) as Tri)

/** An axis-aligned block from the origin, each face a grid of about `step` mm, wound outward. */
export function block(w: number, d: number, h: number, step = 1): Tri[] {
  const tris: Tri[] = []
  // Each face: origin, two edge vectors (u × v points outward).
  const faces: [Vec3, Vec3, Vec3][] = [
    [[0, 0, 0], [0, d, 0], [w, 0, 0]], // bottom, -z
    [[0, 0, h], [w, 0, 0], [0, d, 0]], // top, +z
    [[0, 0, 0], [w, 0, 0], [0, 0, h]], // front, -y
    [[0, d, 0], [0, 0, h], [w, 0, 0]], // back, +y
    [[0, 0, 0], [0, 0, h], [0, d, 0]], // left, -x
    [[w, 0, 0], [0, d, 0], [0, 0, h]], // right, +x
  ]
  for (const [o, u, v] of faces) {
    const nu = Math.max(1, Math.round(Math.hypot(...u) / step))
    const nv = Math.max(1, Math.round(Math.hypot(...v) / step))
    const at = (i: number, j: number): Vec3 => [0, 1, 2].map((k) => o[k] + (u[k] * i) / nu + (v[k] * j) / nv) as Vec3
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        tris.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)])
      }
    }
  }
  return tris
}

/** A solid of revolution about +z from a closed profile of [r, z] points that
 *  starts and ends on the axis, listed so the material lies to the left going
 *  from bottom to top (outward winding). */
export function revolve(profile: [number, number][], segments = 180, step = 1): Tri[] {
  const pts: [number, number][] = []
  for (let i = 0; i < profile.length - 1; i++) {
    const [a, b] = [profile[i], profile[i + 1]]
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    for (let k = 0; k < n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])
  }
  pts.push(profile[profile.length - 1])
  const at = ([r, z]: [number, number], s: number): Vec3 => {
    const t = (2 * Math.PI * (s % segments)) / segments
    return [r * Math.cos(t), r * Math.sin(t), z]
  }
  const tris: Tri[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const [p, q] = [pts[i], pts[i + 1]]
    for (let s = 0; s < segments; s++) {
      if (p[0] > 0) tris.push([at(p, s), at(p, s + 1), at(q, s + 1)])
      if (q[0] > 0) tris.push([at(p, s), at(q, s + 1), at(q, s)])
    }
  }
  return tris
}

export function syntheticFixtures(noise = 0.02): Fixture[] {
  return [
    { name: 'block-40x20x12', nominal: 'block 40 × 20 × 12 from the origin', tris: noisy(block(40, 20, 12), noise) },
    {
      name: 'stepped-shaft',
      nominal: 'about +z: Ø30 × 10 flange, then Ø16 up to z = 25',
      tris: noisy(revolve([[0, 0], [15, 0], [15, 10], [8, 10], [8, 25], [0, 25]]), noise),
    },
  ]
}

export function binaryStl(tris: Tri[], header = 'Eitri synthetic fixture'): Uint8Array {
  const buf = Buffer.alloc(84 + tris.length * 50)
  buf.write(header.slice(0, 80), 0, 'ascii')
  buf.writeUInt32LE(tris.length, 80)
  let o = 84
  for (const [a, b, c] of tris) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const len = Math.hypot(...n) || 1
    for (const x of [...n.map((x) => x / len), ...a, ...b, ...c]) {
      buf.writeFloatLE(x, o)
      o += 4
    }
    o += 2
  }
  return buf
}

/** Writes every synthetic fixture as `<dir>/<name>.stl`; returns the paths. */
export function writeSyntheticFixtures(dir: string): string[] {
  mkdirSync(dir, { recursive: true })
  return syntheticFixtures().map((f) => {
    const path = join(dir, `${f.name}.stl`)
    writeFileSync(path, binaryStl(f.tris))
    return path
  })
}
