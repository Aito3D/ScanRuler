// SPDX-License-Identifier: AGPL-3.0-only
// A change's picks read the bodies as staged for it and are noted for its
// answer only on the session it hands down: a read-only command running
// meanwhile, on the session itself, sees neither (reCommandCore scoped).
import { describe, expect, it } from 'vitest'
import '../plugin'
import { facePicked, scoped, topologyOf, type Topology } from '../app/reCommandCore'
import type { ReverseSession } from '../app/reSession'
import type { BodyInfo } from '../state/reStore'

const face = (hash: number, area: number) => ({ hash, fingerprint: { kind: 'plane', area, centroid: [0, 0, 0] } })
const topology = (...areas: number[]) => ({ faces: areas.map((a, i) => face(i + 1, a)), edges: [] }) as unknown as Topology

describe('a change’s own session', () => {
  it('reads its staged bodies and notes its picks, the session itself neither', () => {
    const now = topology(10, 20)
    const before = topology(30)
    const real = { topologies: new Map([[1, now]]), meshes: new Map() } as unknown as ReverseSession
    const body = { id: 1, name: 'Body 1' } as BodyInfo
    const picks: Record<string, unknown>[] = []
    const own = scoped(real, picks, new Map([[1, before]]))
    expect(topologyOf(own, body)).toBe(before)
    expect(topologyOf(real, body)).toBe(now)
    expect(facePicked(real, body, 1).fingerprint.area).toBe(20)
    expect(picks).toEqual([])
    expect(facePicked(own, body, 0).fingerprint.area).toBe(30)
    expect(picks).toEqual([{ face: 0, kind: 'plane', area: 30, centroid: [0, 0, 0] }])
  })
})
