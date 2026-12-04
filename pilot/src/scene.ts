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

/** Blue (into the model) through green to red (out of it), over ±range mm. */
export function deviationColor(d: number, range: number, out: THREE.Color): THREE.Color {
  if (!Number.isFinite(d)) return out.copy(NO_READING)
  const s = Math.max(-1, Math.min(1, d / range))
  return s < 0 ? out.copy(ZERO).lerp(LOW, -s) : out.copy(ZERO).lerp(HIGH, s)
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
  const off = () => {
    w.removeEventListener('message', listen)
    w.removeEventListener('error', crashed)
  }
  const listen = (e: MessageEvent<ScanReply>) => e.data.id === id && on(e.data) && off()
  // The worker failed to load or died: every request still waiting gets an error, and the next starts a new worker.
  const crashed = (e: ErrorEvent) => {
    off()
    if (scanWorker === w) scanWorker = null
    on({ id, error: e.message || 'scan worker failed' })
  }
  w.addEventListener('message', listen)
  w.addEventListener('error', crashed)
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

/** The deviation map's worst places, found where the scan's points are kept; a copy of `d` is sent.
 *  Rejects when the worker holds another scan's points (or none yet). */
export function findHotspots(d: Float32Array, tolerance: number, radius: number): Promise<Hotspot[]> {
  const copy = d.slice()
  return new Promise((done, fail) => scanAsk({ kind: 'hotspots', d: copy, tolerance, radius }, [copy.buffer], (r) => ('hotspots' in r ? done(r.hotspots) : fail(new Error('error' in r ? r.error : 'no hotspots')), true)))
}

/** The scan's wall thickness per vertex, worked out where its points are kept (seconds on a large scan).
 *  Rejects when the worker holds another scan. */
export function findThickness(vertices: number): Promise<Float32Array> {
  return new Promise((done, fail) => scanAsk({ kind: 'thickness', vertices }, [], (r) => ('thickness' in r ? done(r.thickness) : fail(new Error('error' in r ? r.error : 'no thickness')), true)))
}

const THICK_MID = new THREE.Color('#e8c13a')

/** Thin walls red, up to `min`; then yellow to blue as the wall reaches `top`, the legend's end. */
export function thicknessColor(v: number, min: number, top: number, out: THREE.Color): THREE.Color {
  if (!Number.isFinite(v)) return out.copy(NO_READING)
  if (v < min) return out.copy(HIGH)
  return out.copy(THICK_MID).lerp(LOW, Math.min(1, (v - min) / Math.max(1e-9, top - min)))
}

/** One hue per type of region (0…1), so a glance tells a plane from a cone. */
const REGION_HUE = { plane: 0.6, cylinder: 0.36, cone: 0.08, sphere: 0.8, torus: 0.5, freeform: 0.95 }
export const regionHue = (type: keyof typeof REGION_HUE) => REGION_HUE[type]

/** A region's colour: its type's hue, in one of five shades by its id so neighbours of one type tell apart; grey for no region. */
export function regionColor(region: { id: number; type: keyof typeof REGION_HUE } | undefined, out: THREE.Color): THREE.Color {
  return region ? out.setHSL(REGION_HUE[region.type], 0.55, 0.42 + 0.045 * ((region.id * 3) % 5)) : out.copy(GREY)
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
