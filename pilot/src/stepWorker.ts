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

export interface StepRequest {
  id: number
  step: ArrayBuffer
}

export interface StepMesh {
  id: number
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  /** Edge polylines as line-segment pairs: x0 y0 z0 x1 y1 z1 … */
  edges: Float32Array
}

export type StepReply = StepMesh | { id: number; error: string }

type Kernel = Awaited<ReturnType<(typeof import('occt-wasm'))['OcctKernel']['init']>>
let kernel: Promise<Kernel> | null = null
const load = () => (kernel ??= import('occt-wasm').then((m) => m.OcctKernel.init({ wasm: wasmUrl })))

self.onmessage = async (e: MessageEvent<StepRequest>) => {
  const { id, step } = e.data
  try {
    const k = await load()
    const shape = k.importStep(step)
    try {
      const b = k.getBoundingBox(shape)
      const diag = Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin)
      // About a five-thousandth of the part's size, never coarser than 0.05 mm: no facet shows at any zoom a person uses.
      const chord = Math.min(0.05, Math.max(0.002, diag / 5000))
      const mesh = k.tessellate(shape, { linearDeflection: chord, angularDeflection: 0.1 })
      // The edges from the mesh's own edge polygons, so they lie exactly on the shaded faces.
      const wire = k.wireframe(shape, { source: 'triangulation', deflection: chord })
      const segs: number[] = []
      const g = wire.edgeGroups
      for (let i = 0; i + 2 < g.length; i += 3) {
        const p = wire.points.subarray(g[i], g[i] + g[i + 1])
        for (let j = 0; j + 5 < p.length; j += 3) segs.push(p[j], p[j + 1], p[j + 2], p[j + 3], p[j + 4], p[j + 5])
      }
      const out: StepMesh = { id, positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, edges: new Float32Array(segs) }
      ;(self as unknown as Worker).postMessage(out, [out.positions.buffer, out.normals.buffer, out.indices.buffer, out.edges.buffer])
    } finally {
      k.release(shape)
    }
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies StepReply)
  }
}
