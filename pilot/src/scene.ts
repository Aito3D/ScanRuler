// SPDX-License-Identifier: AGPL-3.0-only
// The 3D view's pieces that need no React: the deviation colours, the STEP
// worker's door, freeing GPU memory, and the grid's step.
import * as THREE from 'three'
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
