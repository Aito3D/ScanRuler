// SPDX-License-Identifier: AGPL-3.0-only
// A helper kernel whose load fails once: the next request loads it again.
// One that trapped is loaded afresh. The STEP files it was sent once stay
// with it for every group it builds, however its builders come and go.
import { describe, expect, it } from 'vitest'
import { Builder } from '../core/build'
import { stepFileKey, type Feature } from '../core/features'
import { createHelperService, type PartRequest } from '../core/reHelper'
import { ReKernel } from '../core/kernel'
import { resolveFeatures } from '../core/resolve'
import { findRegions } from '../core/regions'
import type { Sketch } from '../core/sketch'
import { extrudeAll, rectangleSketch } from './reKit'

describe('a helper kernel', () => {
  it('tries the load again after one that failed', async () => {
    let loads = 0
    const service = createHelperService(async () => {
      if (++loads === 1) throw new Error('the network dropped')
      return {} as ReKernel
    })
    const first = await service.handle({ type: 'init', requestId: 1 })
    expect(first.response).toMatchObject({ type: 'error', message: 'the network dropped' })
    const second = await service.handle({ type: 'init', requestId: 2 })
    expect(second.response).toEqual({ type: 'init-ok', requestId: 2 })
    expect(loads).toBe(2)
  })

  it('loads a fresh kernel after one that trapped', async () => {
    let loads = 0
    const service = createHelperService(async () => ({ trapped: ++loads === 1 ? 'unreachable' : null }) as ReKernel)
    // A request the builder cannot play: what fails after the trap.
    const bad = { type: 'part', requestId: 1, group: 'g', keep: ['g'], steps: null, sketches: [], have: [] } as unknown as PartRequest
    expect((await service.handle(bad)).response.type).toBe('error')
    await service.handle({ type: 'init', requestId: 2 })
    expect(loads).toBe(2)
    // A kernel that has not trapped is kept through an error.
    await service.handle({ ...bad, requestId: 3 })
    await service.handle({ type: 'init', requestId: 4 })
    expect(loads).toBe(2)
  })

  it('keeps a STEP file sent once for every group and builder after', async () => {
    const kernel = await ReKernel.load()
    const maker = new Builder(kernel)
    const a = rectangleSketch(1, 10, 10)
    const features: Feature[] = [a, extrudeAll(2, a, 0, 2)]
    const sketches = new Map<number, Sketch>([[1, a.sketch]])
    maker.build(resolveFeatures(features, { sections: [], elements: [], modelCenter: [0, 0, 0] }, (f) => findRegions(f.sketch)), (id) => sketches.get(id), true)
    const text = maker.exportStep([2], [{ name: 'Plate', color: '#1d3f7a' }])
    maker.dispose()
    const key = stepFileKey(text)

    const service = createHelperService(async () => kernel)
    let requestId = 0
    const part = (group: string, keep: string[], id: number, withFile: boolean) =>
      service.handle({
        type: 'part',
        requestId: ++requestId,
        group,
        keep,
        steps: [{ kind: 'import', id, name: `Import ${id}`, file: key }] as PartRequest['steps'],
        sketches: [],
        ...(withFile ? { stepFiles: [[key, text]] as [string, string][] } : {}),
        have: [],
      })
    const ok = async (p: ReturnType<typeof part>) => {
      const { response } = await p
      expect(response.type).toBe('part-ok')
      const objects = response.type === 'part-ok' ? (response.part?.objects ?? []) : []
      expect(objects.some((o) => o.kind === 'body')).toBe(true)
    }
    // Sent with the first group; a second group on this helper is not sent it.
    await ok(part('A', ['A'], 10, true))
    await ok(part('B', ['A', 'B'], 20, false))
    // Group A let go and built again: a new builder.
    await ok(part('B', ['B'], 21, false))
    await ok(part('A', ['A', 'B'], 11, false))
  })
})
