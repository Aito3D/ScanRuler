// SPDX-License-Identifier: AGPL-3.0-only
// The model's STEP turned into what the 3D view draws, off the main thread:
// its faces meshed from the exact surfaces (so the normals are the surface's,
// and curved faces show no facets) and its edges taken from the B-rep's own
// curves, as a CAD view draws them.
//
// The kernel is Open CASCADE Technology (LGPL-2.1 with the Open CASCADE
// exception), compiled to WebAssembly by occt-wasm (MIT / Apache-2.0). Both are
// loaded as separate, replaceable files — the JS chunk is imported on demand
// and the .wasm binary is its own asset — as CONTRIBUTING.md records.
import wasmUrl from 'occt-wasm/dist/occt-wasm.wasm?url'
import { readStep, type Kernel, type StepMeshData } from './stepRead.ts'

export interface StepRequest {
  id: number
  step: ArrayBuffer
}

export type StepMesh = StepMeshData & { id: number }

export type StepReply = StepMesh | { id: number; error: string }

let kernel: Promise<Kernel> | null = null
const load = () => (kernel ??= import('occt-wasm').then((m) => m.OcctKernel.init({ wasm: wasmUrl })))

self.onmessage = async (e: MessageEvent<StepRequest>) => {
  const { id, step } = e.data
  try {
    const out: StepMesh = { id, ...readStep(await load(), step) }
    ;(self as unknown as Worker).postMessage(out, [out.positions.buffer, out.normals.buffer, out.indices.buffer, out.edges.buffer, out.faceOf.buffer, out.edgeOf.buffer])
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies StepReply)
  }
}
