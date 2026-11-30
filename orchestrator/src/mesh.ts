// SPDX-License-Identifier: AGPL-3.0-only
// Mesh maths for the pilot window, no DOM: the scan as one indexed mesh, and
// each scan vertex's signed distance to a snapshot's model. Runs in Node (and
// in a worker thread, so the job's event loop never waits on it).
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { BufferGeometry, Vector3 } from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { MeshBVH } from 'three-mesh-bvh'
import { DEVIATION_REACH } from './core/criteria.ts'

export interface IndexedMesh {
  positions: Float32Array
  index: Uint32Array
}

/** A rigid pose as upstream reports an applied alignment: p' = R p + t, R row-major. */
export interface Pose {
  r: number[]
  t: number[]
}

const arrayBufferOf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

function parse(path: string): BufferGeometry {
  const bytes = readFileSync(path)
  switch (extname(path).toLowerCase()) {
    case '.stl':
      return new STLLoader().parse(arrayBufferOf(bytes))
    case '.ply':
      return new PLYLoader().parse(arrayBufferOf(bytes))
    case '.obj': {
      const parts: BufferGeometry[] = []
      new OBJLoader().parse(bytes.toString('utf8')).traverse((o) => {
        const g = (o as { geometry?: BufferGeometry }).geometry
        if (g) parts.push(g)
      })
      const merged = mergeGeometries(parts.map((g) => new BufferGeometry().setAttribute('position', g.getAttribute('position'))))
      if (!merged) throw new Error(`No mesh in ${path}`)
      return merged
    }
    default:
      // shortcut: 3MF needs a DOM parser in Node; add one if 3MF scans turn up.
      throw new Error(`The pilot window cannot read ${extname(path)} scans yet`)
  }
}

/** The scan as one indexed mesh, vertices shared, normals and the rest dropped. */
export function loadScanMesh(path: string): IndexedMesh {
  const raw = parse(path)
  const bare = new BufferGeometry().setAttribute('position', raw.getAttribute('position'))
  if (raw.index) bare.setIndex(raw.index)
  const g = mergeVertices(bare)
  return { positions: Float32Array.from(g.getAttribute('position').array), index: Uint32Array.from(g.index!.array) }
}

/** [vertex count, index count, positions, index] in one buffer, as the pilot reads it. */
export function encodeMesh(m: IndexedMesh): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32LE(m.positions.length / 3, 0)
  head.writeUInt32LE(m.index.length, 4)
  return Buffer.concat([head, Buffer.from(m.positions.buffer, m.positions.byteOffset, m.positions.byteLength), Buffer.from(m.index.buffer, m.index.byteOffset, m.index.byteLength)])
}

export function decodeMesh(b: Buffer): IndexedMesh {
  const n = b.readUInt32LE(0)
  const k = b.readUInt32LE(4)
  const copy = Uint8Array.from(b.subarray(8, 8 + n * 12 + k * 4)).buffer
  return { positions: new Float32Array(copy, 0, n * 3), index: new Uint32Array(copy, n * 12, k) }
}

/** Each scan vertex's signed distance to the model (mm, + outside the model),
 *  NaN where the model is further than `reach`. The scan is first moved by
 *  `pose`, the alignment the app applied, so both are in the model's frame.
 *  The sign is taken from the nearest face's normal: shortcut: near sharp
 *  edges a vertex can read the wrong side; use a pseudo-normal if that shows. */
export function signedDeviation(scan: Float32Array, pose: Pose | null, modelStl: Buffer, reach = DEVIATION_REACH): Float32Array {
  const model = new STLLoader().parse(arrayBufferOf(modelStl))
  const geometry = mergeVertices(new BufferGeometry().setAttribute('position', model.getAttribute('position')))
  const bvh = new MeshBVH(geometry)
  const pos = geometry.getAttribute('position')
  const index = geometry.index!
  const out = new Float32Array(scan.length / 3)
  const p = new Vector3()
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  const n = new Vector3()
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  const r = pose?.r
  const t = pose?.t
  for (let i = 0; i < out.length; i++) {
    const [x, y, z] = [scan[3 * i], scan[3 * i + 1], scan[3 * i + 2]]
    if (r && t) p.set(r[0] * x + r[1] * y + r[2] * z + t[0], r[3] * x + r[4] * y + r[5] * z + t[1], r[6] * x + r[7] * y + r[8] * z + t[2])
    else p.set(x, y, z)
    if (!bvh.closestPointToPoint(p, hit, 0, reach)) {
      out[i] = NaN
      continue
    }
    const f = hit.faceIndex * 3
    a.fromBufferAttribute(pos, index.getX(f))
    b.fromBufferAttribute(pos, index.getX(f + 1))
    c.fromBufferAttribute(pos, index.getX(f + 2))
    n.subVectors(c, b).cross(a.clone().sub(b)).normalize()
    out[i] = n.dot(p.sub(hit.point)) >= 0 ? hit.distance : -hit.distance
  }
  return out
}
