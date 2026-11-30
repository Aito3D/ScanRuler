// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/scanWorker.test.ts
// The worker run in this process: `self` is a stand-in that keeps what it posts, fetch serves scan.bin.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import type { ScanReply, ScanRequest } from './scanWorker.ts'

const posted: { m: ScanReply; transfer: Transferable[] }[] = []
const worker: { onmessage?: (e: { data: ScanRequest }) => Promise<void>; postMessage: (m: ScanReply, t: Transferable[]) => void } = {
  postMessage: (m, transfer) => posted.push({ m, transfer }),
}
;(globalThis as unknown as { self: unknown }).self = worker
await import('./scanWorker.ts')

/** scan.bin as the pilot server writes it: the two counts, the points, the triangles' indices. */
function scanBin(points: number[], tris: number[]): ArrayBuffer {
  const b = new ArrayBuffer(8 + points.length * 4 + tris.length * 4)
  new Uint32Array(b, 0, 2).set([points.length / 3, tris.length])
  new Float32Array(b, 8, points.length).set(points)
  new Uint32Array(b, 8 + points.length * 4, tris.length).set(tris)
  return b
}
// A tetrahedron, its faces turned outward.
const POINTS = [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]
const TRIS = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]

async function ask(req: ScanRequest, serve?: (url: string) => Response): Promise<ScanReply[]> {
  const saved = globalThis.fetch
  if (serve) globalThis.fetch = (async (url: string) => serve(url)) as typeof fetch
  const from = posted.length
  try {
    await worker.onmessage!({ data: req })
  } finally {
    globalThis.fetch = saved
  }
  return posted.slice(from).map((p) => p.m)
}

test('hotspots before any scan is read are refused, not answered "none"', async () => {
  const [r] = await ask({ id: 1, kind: 'hotspots', d: new Float32Array([5, 5, 5, 5]), tolerance: 0.1, radius: 1 })
  assert.deepEqual(r, { id: 1, error: 'not the scan held' })
})

test('a scan comes back as its mesh with normals, then its picking tree', async () => {
  let asked = ''
  const replies = await ask({ id: 2, kind: 'scan', url: 'http://pilot.test/scan.bin' }, (url) => ((asked = url), new Response(scanBin(POINTS, TRIS))))
  assert.equal(asked, 'http://pilot.test/scan.bin')
  assert.deepEqual(replies.map((r) => ('kind' in r ? r.kind : 'error')), ['mesh', 'bvh'])
  const mesh = replies[0] as Extract<ScanReply, { kind: 'mesh' }>
  assert.equal(mesh.id, 2)
  assert.deepEqual(Array.from(mesh.position), POINTS)
  assert.deepEqual(Array.from(mesh.index), TRIS)
  assert.equal(mesh.normals.length, POINTS.length)
  // The top corner's normal is its three faces' normals weighted by area: −x, −y and 100√3 along (1, 1, 1) sum to +z.
  const n = Array.from(mesh.normals.slice(9, 12))
  assert.ok(Math.abs(n[0]) < 1e-6 && Math.abs(n[1]) < 1e-6 && Math.abs(n[2] - 1) < 1e-6, `normal ${n}`)
  const tree = replies[1] as Extract<ScanReply, { kind: 'bvh' }>
  assert.ok(tree.roots.length >= 1 && tree.roots.every((r) => r.byteLength > 0))
  assert.equal(tree.indirect.length, TRIS.length / 3, 'one entry per triangle')
  // Rebuilt as loadScan does on the page, the tree picks on the mesh as drawn.
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(mesh.position, 3))
  g.setIndex(new THREE.BufferAttribute(mesh.index, 1))
  const bvh = MeshBVH.deserialize({ version: 1, roots: tree.roots, index: null, indirectBuffer: tree.indirect } as never, g, { setIndex: false })
  const hit = bvh.raycastFirst(new THREE.Ray(new THREE.Vector3(2, 2, -5), new THREE.Vector3(0, 0, 1)), THREE.DoubleSide)
  assert.ok(hit && Math.abs(hit.point.z) < 1e-6, 'the floor, from below')
})

test('hotspots are found on the points of the scan last read, and not on a map of another', async () => {
  const [r] = await ask({ id: 3, kind: 'hotspots', d: new Float32Array([0, 0.5, 0, -0.9]), tolerance: 0.1, radius: 1 })
  assert.deepEqual(r, { id: 3, kind: 'hotspots', hotspots: [{ point: [0, 0, 10], d: new Float32Array([-0.9])[0], count: 1 }, { point: [10, 0, 0], d: 0.5, count: 1 }] })
  const [other] = await ask({ id: 4, kind: 'hotspots', d: new Float32Array([1, 1, 1]), tolerance: 0.1, radius: 1 })
  assert.deepEqual(other, { id: 4, error: 'not the scan held' })
})

test('a scan the server cannot give answers its error, and forgets the last scan’s points', async () => {
  const [r] = await ask({ id: 5, kind: 'scan', url: 'http://pilot.test/gone.bin' }, () => new Response('', { status: 404 }))
  assert.deepEqual(r, { id: 5, error: '404' })
  const [h] = await ask({ id: 6, kind: 'hotspots', d: new Float32Array([0, 0.5, 0, -0.9]), tolerance: 0.1, radius: 1 })
  assert.deepEqual(h, { id: 6, error: 'not the scan held' })
})

test('a slower scan read that a newer one superseded posts nothing and leaves the newer scan’s points', async () => {
  const saved = globalThis.fetch
  let release!: () => void
  const slow = new Promise<void>((done) => (release = done))
  globalThis.fetch = (async (url: string) => {
    if (url.endsWith('old.bin')) await slow
    // The old scan has 5 points, the new one the tetrahedron's 4.
    return new Response(url.endsWith('old.bin') ? scanBin([...POINTS, 1, 1, 1], TRIS) : scanBin(POINTS, TRIS))
  }) as typeof fetch
  const from = posted.length
  try {
    const old = worker.onmessage!({ data: { id: 7, kind: 'scan', url: 'http://pilot.test/old.bin' } })
    await worker.onmessage!({ data: { id: 8, kind: 'scan', url: 'http://pilot.test/new.bin' } })
    release()
    await old
  } finally {
    globalThis.fetch = saved
  }
  assert.deepEqual(posted.slice(from).map((p) => p.m.id), [8, 8], 'the newer scan’s mesh and tree only')
  const [h] = await ask({ id: 9, kind: 'hotspots', d: new Float32Array([0, 0.5, 0, -0.9]), tolerance: 0.1, radius: 1 })
  assert.equal('hotspots' in h && h.hotspots.length, 2)
})

test('the wall thickness of the scan held comes back; a newer scan asked for meanwhile stops it', async () => {
  // A closed sphere of radius 10: more vertices than one step, so the worker lets messages in.
  const sphere = new THREE.SphereGeometry(10, 256, 128)
  const bin = scanBin(Array.from(sphere.getAttribute('position').array), Array.from(sphere.getIndex()!.array))
  const n = sphere.getAttribute('position').count
  await ask({ id: 20, kind: 'scan', url: 'http://pilot.test/sphere.bin' }, () => new Response(bin.slice(0)))
  const [whole] = await ask({ id: 21, kind: 'thickness', vertices: n })
  assert.ok('thickness' in whole && whole.thickness.length === n, JSON.stringify('error' in whole && whole))
  const from = posted.length
  const running = worker.onmessage!({ data: { id: 22, kind: 'thickness', vertices: n } })
  const saved = globalThis.fetch
  globalThis.fetch = (async () => new Response(scanBin(POINTS, TRIS))) as typeof fetch
  try {
    await Promise.all([running, worker.onmessage!({ data: { id: 23, kind: 'scan', url: 'http://pilot.test/next.bin' } })])
  } finally {
    globalThis.fetch = saved
  }
  assert.deepEqual(posted.slice(from).filter((p) => p.m.id === 22).map((p) => p.m), [{ id: 22, error: 'superseded' }])
})
