// SPDX-License-Identifier: AGPL-3.0-only
// The scan made ready off the main thread: read, its normals worked out, and
// its picking tree built, so a scan of millions of triangles never freezes the
// window. The mesh goes back first, to be drawn; the tree follows. A copy of
// its points stays here for the deviation map's worst places.
import { BufferAttribute, BufferGeometry } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { hotspots, type Hotspot } from './deviation.ts'

export type ScanRequest = { id: number; kind: 'scan'; url: string } | { id: number; kind: 'hotspots'; d: Float32Array; tolerance: number; radius: number }

export type ScanReply =
  /** `position` and `index` are views on scan.bin as sent (two counts, the points, the triangles' indices). */
  | { id: number; kind: 'mesh'; position: Float32Array; index: Uint32Array; normals: Float32Array }
  /** The tree, indirect: it leaves the index the view draws in its order. */
  | { id: number; kind: 'bvh'; roots: ArrayBuffer[]; indirect: Uint32Array }
  | { id: number; kind: 'hotspots'; hotspots: Hotspot[] }
  | { id: number; error: string }

/** The points of the scan last read, for `hotspots`. */
let positions: Float32Array | null = null
const post = (m: ScanReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer)

self.onmessage = async (e: MessageEvent<ScanRequest>) => {
  const r = e.data
  try {
    if (r.kind === 'hotspots') {
      // A map of another scan (the job changed meanwhile) finds nothing.
      post({ id: r.id, kind: 'hotspots', hotspots: positions && positions.length === r.d.length * 3 ? hotspots(r.d, positions, r.tolerance, r.radius) : [] })
      return
    }
    positions = null
    const res = await fetch(r.url)
    if (!res.ok) throw new Error(String(res.status))
    const buffer = await res.arrayBuffer()
    const [vertices, indices] = new Uint32Array(buffer, 0, 2)
    const position = new Float32Array(buffer, 8, vertices * 3)
    const index = new Uint32Array(buffer, 8 + vertices * 12, indices)
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(position, 3))
    g.setIndex(new BufferAttribute(index, 1))
    g.computeVertexNormals()
    const normals = g.getAttribute('normal').array as Float32Array
    const kept = { position: position.slice(), index: index.slice() }
    post({ id: r.id, kind: 'mesh', position, index, normals }, [buffer, normals.buffer])
    positions = kept.position
    const h = new BufferGeometry()
    h.setAttribute('position', new BufferAttribute(kept.position, 3))
    h.setIndex(new BufferAttribute(kept.index, 1))
    const s = MeshBVH.serialize(new MeshBVH(h, { indirect: true }), { cloneBuffers: false })
    post({ id: r.id, kind: 'bvh', roots: s.roots, indirect: s.indirectBuffer as Uint32Array }, [...s.roots, (s.indirectBuffer as Uint32Array).buffer])
  } catch (err) {
    post({ id: r.id, error: err instanceof Error ? err.message : String(err) })
  }
}
