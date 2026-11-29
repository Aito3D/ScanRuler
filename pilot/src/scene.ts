// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view's pieces that need no React: the deviation colours, the STEP
// worker's door, freeing GPU memory, and the grid's step.
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import type { Hotspot } from './deviation.ts'
import type { ScanReply, ScanRequest } from './scanWorker.ts'
import type { StepMesh, StepReply } from './stepWorker.ts'

export const GREY = new THREE.Color(0.6, 0.62, 0.65)
export const QUIET = new THREE.Color(0.7, 0.72, 0.74)
export const NO_READING = new THREE.Color(0.32, 0.33, 0.36)
export const LOW = new THREE.Color('#2f6fdb')
export const ZERO = new THREE.Color('#2fb36b')
export const HIGH = new THREE.Color('#e0473a')
export const BETTER = new THREE.Color('#2fb36b')
export const WORSE = new THREE.Color('#e0473a')

/** Blue (into the model) through green to red (out of it), over ±range mm. */
export function deviationColor(d: number, range: number, out: THREE.Color): THREE.Color {
  if (!Number.isFinite(d)) return out.copy(NO_READING)
  const s = Math.max(-1, Math.min(1, d / range))
  return s < 0 ? out.copy(ZERO).lerp(LOW, -s) : out.copy(ZERO).lerp(HIGH, s)
}

/** Green where the model came closer to the scan, red where it went away, grey where nothing moved. */
export function changeColor(c: number, range: number, quiet: number, out: THREE.Color): THREE.Color {
  if (!Number.isFinite(c)) return out.copy(NO_READING)
  if (Math.abs(c) < quiet) return out.copy(QUIET)
  const s = Math.min(1, Math.abs(c) / range)
  return out.copy(QUIET).lerp(c < 0 ? BETTER : WORSE, 0.35 + 0.65 * s)
}

/** The STEP reader, one worker for the page, started on first use. */
let stepWorker: Worker | null = null
let stepSeq = 0
export function meshStep(step: ArrayBuffer): Promise<StepMesh> {
  stepWorker ??= new Worker(new URL('./stepWorker.ts', import.meta.url), { type: 'module' })
  const w = stepWorker
  const id = ++stepSeq
  return new Promise((done, fail) => {
    const off = () => {
      w.removeEventListener('message', on)
      w.removeEventListener('error', crashed)
    }
    const on = (e: MessageEvent<StepReply>) => {
      if (e.data.id !== id) return
      off()
      if ('error' in e.data) fail(new Error(e.data.error))
      else done(e.data)
    }
    // The worker failed to load or died: every request still waiting falls back to the mesh, and the next starts a new worker.
    const crashed = (e: ErrorEvent) => {
      off()
      if (stepWorker === w) stepWorker = null
      fail(new Error(e.message || 'STEP worker failed'))
    }
    w.addEventListener('message', on)
    w.addEventListener('error', crashed)
    w.postMessage({ id, step }, [step])
  })
}

/** The scan worker, one for the page: it keeps the last scan's points for the hotspots. */
let scanWorker: Worker | null = null
let scanSeq = 0
type Ask<R> = R extends unknown ? Omit<R, 'id'> : never
const scanAsk = (req: Ask<ScanRequest>, transfer: Transferable[], on: (r: ScanReply) => boolean): (() => void) => {
  scanWorker ??= new Worker(new URL('./scanWorker.ts', import.meta.url), { type: 'module' })
  const w = scanWorker
  const id = ++scanSeq
  const off = () => w.removeEventListener('message', listen)
  const listen = (e: MessageEvent<ScanReply>) => e.data.id === id && on(e.data) && off()
  w.addEventListener('message', listen)
  w.postMessage({ ...req, id } as ScanRequest, transfer)
  return off
}

/** Reads the scan off the main thread: `onMesh` with its geometry, normals included, then `onTree`
 *  once it can be picked on; `onError` instead when it cannot be read. Returns the cancel. */
export function loadScan(url: string, onMesh: (g: THREE.BufferGeometry) => void, onTree: () => void, onError: (why: string) => void): () => void {
  let g: THREE.BufferGeometry | null = null
  return scanAsk({ kind: 'scan', url: new URL(url, location.href).href }, [], (r) => {
    if ('error' in r) {
      onError(r.error)
      return true
    }
    if (r.kind === 'mesh') {
      g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(r.position, 3))
      g.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3))
      g.setIndex(new THREE.BufferAttribute(r.index, 1))
      onMesh(g)
      return false
    }
    if (r.kind === 'bvh' && g) {
      g.boundsTree = MeshBVH.deserialize({ version: 1, roots: r.roots, index: null, indirectBuffer: r.indirect } as never, g, { setIndex: false })
      onTree()
    }
    return true
  })
}

/** The deviation map's worst places, found where the scan's points are kept; a copy of `d` is sent. */
export function findHotspots(d: Float32Array, tolerance: number, radius: number): Promise<Hotspot[]> {
  const copy = d.slice()
  return new Promise((done) => scanAsk({ kind: 'hotspots', d: copy, tolerance, radius }, [copy.buffer], (r) => (done('hotspots' in r ? r.hotspots : []), true)))
}

/** Frees what an object and its children hold on the GPU. */
export function disposeTree(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh
    m.geometry?.disposeBoundsTree?.()
    m.geometry?.dispose()
    for (const mat of [m.material].flat()) {
      ;(mat as THREE.SpriteMaterial | undefined)?.map?.dispose()
      mat?.dispose()
    }
  })
}

/** 1, 2 or 5 times a power of ten, near `v`. */
export const niceStep = (v: number) => {
  const p = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 5, 10].map((k) => k * p).find((s) => s >= v) ?? 10 * p
}
