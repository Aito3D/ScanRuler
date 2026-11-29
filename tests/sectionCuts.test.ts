// SPDX-License-Identifier: AGPL-3.0-only
// Keeping finished sections' cuts in step with their planes, against a
// stand-in worker: what is asked for, what lands, and what a scan replaced
// mid-cut throws away.
import { afterEach, describe, expect, it } from 'vitest'
import { sectionCuts } from '../src/app/sectionCuts'
import { EDGE_MIN_FEATURE_MM } from '../src/core/flat/edges'
import type { SectionFrame } from '../src/core/section/frame'
import type { SectionCut } from '../src/core/section/slice'
import type { MeshWorkerClient } from '../src/core/workerClient'
import type { Section } from '../src/state/sectionModel'
import { useStore } from '../src/state/store'

const frame = (z: number): SectionFrame => ({ origin: [0, 0, z], normal: [0, 0, 1], basisU: [1, 0, 0], basisV: [0, 1, 0] })

const section = (id: number, z: number): Section =>
  ({ id, name: `S${id}`, color: '#fff', visible: true, frame: frame(z), ref: null, offset: z }) as Section

const cutAt = (z: number): SectionCut => ({ points: new Float32Array([0, 0, z, 1, 0, z]), offsets: new Uint32Array([0, 2]) })

/** A worker that answers each section request with `answer`. */
function fakeClient(answer: (origin: number[], call: number) => Promise<SectionCut>) {
  const calls: { origin: number[]; normal: number[]; minFeature: number }[] = []
  const client = {
    scanVersion: 1,
    section: (origin: number[], normal: number[], minFeature: number) => {
      calls.push({ origin, normal, minFeature })
      return answer(origin, calls.length)
    },
  }
  return { client, calls, ref: { current: client as unknown as MeshWorkerClient } }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('sectionCuts', () => {
  afterEach(() => useStore.setState({ sections: [] }))

  it('cuts a section that has no cut, once, and keeps it with its key', async () => {
    const { calls, ref } = fakeClient(async (o) => cutAt(o[2]))
    useStore.setState({ sections: [section(1, 5)] })
    const cuts = sectionCuts(ref)
    cuts.pumpSections()
    cuts.pumpSections() // in flight: not asked twice
    await settle()
    expect(calls).toEqual([{ origin: [0, 0, 5], normal: [0, 0, 1], minFeature: EDGE_MIN_FEATURE_MM }])
    const sec = useStore.getState().sections[0]
    expect(sec.cut?.points[2]).toBe(5)
    expect(sec.cutKey).toBeTruthy()
    expect(sec.message).toBeUndefined()
    cuts.pumpSections()
    await settle()
    expect(calls).toHaveLength(1)
  })

  it('writes a failed cut on the section and does not ask again', async () => {
    const { calls, ref } = fakeClient(async () => {
      throw new Error('no triangles here')
    })
    useStore.setState({ sections: [section(2, 9)] })
    const cuts = sectionCuts(ref)
    cuts.pumpSections()
    await settle()
    expect(useStore.getState().sections[0].message).toBe('no triangles here')
    expect(useStore.getState().sections[0].cut).toBeUndefined()
    expect(calls).toHaveLength(1)
  })

  it('drops a cut taken on a scan since replaced, and takes it again', async () => {
    const holder: { client?: { scanVersion: number } } = {}
    const { client, calls, ref } = fakeClient(async (o, call) => {
      if (call === 1) holder.client!.scanVersion++ // a new scan arrives mid-cut
      return cutAt(o[2] + call * 100)
    })
    holder.client = client
    useStore.setState({ sections: [section(3, 1)] })
    sectionCuts(ref).pumpSections()
    await settle()
    await settle()
    expect(calls).toHaveLength(2)
    // The second answer, not the first.
    expect(useStore.getState().sections[0].cut?.points[2]).toBe(201)
  })

  it('cuts again when the plane moves, while watching', async () => {
    const { calls, ref } = fakeClient(async (o) => cutAt(o[2]))
    useStore.setState({ sections: [section(4, 1)] })
    const stop = sectionCuts(ref).watch()
    try {
      await settle()
      expect(calls).toHaveLength(1)
      useStore.setState((s) => ({ sections: s.sections.map((sec) => ({ ...sec, frame: frame(7), offset: 7 })) }))
      await settle()
      expect(calls.map((c) => c.origin[2])).toEqual([1, 7])
      expect(useStore.getState().sections[0].cut?.points[2]).toBe(7)
    } finally {
      stop()
    }
  })
})
