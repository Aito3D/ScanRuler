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

/** A w × d × h plate from the origin with a round hole of radius r through it
 *  at (cx, cy). Top and bottom are rings of quads from the hole's edge out to
 *  the rectangle, one spoke per boundary point, so every edge is shared. */
export function plateWithHole(w: number, d: number, h: number, cx: number, cy: number, r: number, step = 1): Tri[] {
  // The rectangle's boundary, counter-clockwise from (0, 0), corners included.
  const outer: [number, number][] = []
  const corners: [number, number][] = [[0, 0], [w, 0], [w, d], [0, d]]
  for (let i = 0; i < 4; i++) {
    const [a, b] = [corners[i], corners[(i + 1) % 4]]
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    for (let k = 0; k < n; k++) outer.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n])
  }
  const inner = outer.map(([x, y]): [number, number] => {
    const a = Math.atan2(y - cy, x - cx)
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  })
  const rings = Math.max(2, Math.round((Math.min(w, d) / 2 - r) / step))
  const at = (i: number, k: number): [number, number] => {
    const [o, n] = [outer[i % outer.length], inner[i % outer.length]]
    return [n[0] + ((o[0] - n[0]) * k) / rings, n[1] + ((o[1] - n[1]) * k) / rings]
  }
  const layers = Math.max(1, Math.round(h / step))
  const tris: Tri[] = []
  for (let i = 0; i < outer.length; i++) {
    for (let k = 0; k < rings; k++) {
      const [a, b, c, e] = [at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1)]
      const up = (p: [number, number]): Vec3 => [p[0], p[1], h]
      const down = (p: [number, number]): Vec3 => [p[0], p[1], 0]
      // a → b runs round the hole, a → e outward: (e − a) × (b − a) points up.
      tris.push([up(a), up(c), up(b)], [up(a), up(e), up(c)])
      tris.push([down(a), down(b), down(c)], [down(a), down(c), down(e)])
    }
    for (let j = 0; j < layers; j++) {
      const [z0, z1] = [(h * j) / layers, (h * (j + 1)) / layers]
      const [o0, o1] = [at(i, rings), at(i + 1, rings)]
      tris.push([[o0[0], o0[1], z0], [o1[0], o1[1], z0], [o1[0], o1[1], z1]], [[o0[0], o0[1], z0], [o1[0], o1[1], z1], [o0[0], o0[1], z1]])
      const [n0, n1] = [at(i, 0), at(i + 1, 0)]
      // The hole's wall faces the axis: wound the other way.
      tris.push([[n0[0], n0[1], z0], [n1[0], n1[1], z1], [n1[0], n1[1], z0]], [[n0[0], n0[1], z0], [n0[0], n0[1], z1], [n1[0], n1[1], z1]])
    }
  }
  return tris
}

/** A block from the origin whose two top edges along x are rounded: the one at y = 0 at a radius running evenly from
 *  `r0` at x = 0 to `r1` at x = w, the one at y = d at `rBack` all along. Each cross-section is the block's rectangle
 *  with an arc tangent to the top and to the wall at that x's radius — a variable round as CAD draws one, to within
 *  r·(dr/dx)² of the rolling ball's (0.015 mm here). Sections are a grid of about `step` mm along x with the same
 *  points in the same order, so the skin is quads between them; the two ends are rings shrinking to their middle. */
export function blockWithVaryingRound(w: number, d: number, h: number, r0: number, r1: number, rBack: number, step = 1): Tri[] {
  const arcN = 12
  const along = (a: [number, number], b: [number, number], n: number): [number, number][] => Array.from({ length: n }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
  // Counter-clockwise seen from +x (y right, z up): bottom, back wall, back arc, top, front arc, front wall.
  const section = (r: number): [number, number][] => [
    ...along([0, 0], [d, 0], Math.round(d / step)),
    ...along([d, 0], [d, h - rBack], Math.round(h / step)),
    ...Array.from({ length: arcN }, (_, i): [number, number] => [d - rBack + rBack * Math.cos((Math.PI / 2) * (i / arcN)), h - rBack + rBack * Math.sin((Math.PI / 2) * (i / arcN))]),
    ...along([d - rBack, h], [r, h], Math.round(d / step)),
    ...Array.from({ length: arcN }, (_, i): [number, number] => [r - r * Math.sin((Math.PI / 2) * (i / arcN)), h - r + r * Math.cos((Math.PI / 2) * (i / arcN))]),
    ...along([0, h - r], [0, 0], Math.round(h / step)),
  ]
  const nx = Math.max(1, Math.round(w / step))
  const rings = Array.from({ length: nx + 1 }, (_, i) => section(r0 + ((r1 - r0) * i) / nx).map(([y, z]): Vec3 => [(w * i) / nx, y, z]))
  const tris: Tri[] = []
  const n = rings[0].length
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < n; j++) {
      const a = rings[i][j], b = rings[i][(j + 1) % n], c = rings[i + 1][(j + 1) % n], e = rings[i + 1][j]
      tris.push([a, c, e], [a, b, c])
    }
  // An end: its outline drawn in towards its middle ring by ring, the last one a fan.
  const cap = (ring: Vec3[], outward: 1 | -1) => {
    const mid: Vec3 = [ring[0][0], d / 2, h / 2]
    const levels = Math.max(2, Math.round(Math.min(d, h) / 2 / step))
    // The outline's own points on the first ring, to the bit: the skin ends on them.
    const at = (k: number, j: number): Vec3 => k === 0 ? ring[j % n] : [mid[0], mid[1] + ((ring[j % n][1] - mid[1]) * (levels - k)) / levels, mid[2] + ((ring[j % n][2] - mid[2]) * (levels - k)) / levels]
    const push = (a: Vec3, b: Vec3, c: Vec3) => tris.push(outward === 1 ? [a, b, c] : [a, c, b])
    for (let k = 0; k < levels; k++)
      for (let j = 0; j < n; j++) {
        if (k === levels - 1) push(at(k, j), at(k, j + 1), mid)
        else {
          push(at(k, j), at(k, j + 1), at(k + 1, j + 1))
          push(at(k, j), at(k + 1, j + 1), at(k + 1, j))
        }
      }
  }
  cap(rings[nx], 1)
  cap(rings[0], -1)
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
    { name: 'plate-hole', nominal: 'plate 60 × 40 × 8 from the origin, Ø10 through hole at (30, 20)', tris: noisy(plateWithHole(60, 40, 8, 30, 20, 5), noise) },
    {
      name: 'block-varying-round',
      nominal: 'block 80 × 40 × 20 from the origin; top edge at y = 0 rounded R2 at x = 0 running evenly to R6 at x = 80; top edge at y = 40 rounded R4 all along; every other edge sharp',
      tris: noisy(blockWithVaryingRound(80, 40, 20, 2, 6, 4), noise),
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
