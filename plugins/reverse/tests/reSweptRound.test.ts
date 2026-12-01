// SPDX-License-Identifier: AGPL-3.0-only
// A round the kernel refuses, built as a swept tool (`swept` on a fillet):
// the corner's section extruded along a straight edge or revolved along a
// circular one, cut from the body or joined to it — the volume it leaves,
// whose faces the new ones are, the edges it does not cover, and nothing
// changed without it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Builder } from '../core/build'
import type { Feature, FilletFeature, SketchFeature } from '../core/features'
import type { EdgeFingerprint } from '../core/topo'
import { ReKernel } from '../core/kernel'
import { KernelError } from '../core/kernelOps'
import { addEntity } from '../core/sketch'
import { build, extrudeAll, rectangleSketch, sketchOf } from './reKit'

const kernelPromise = ReKernel.load()
const FILLET = 9
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

/** What a round of radius r leaves between a square corner and its arc. */
const corner = (r: number) => r * r - (Math.PI * r * r) / 4

/**
 * The volume of a corner's section revolved a full turn about an axis, the
 * corner at `rc` from it and the arc's centre at `rc + r`: by Pappus, 2π
 * times each area's own distance from the axis — the square r × r, its
 * middle at rc + r/2, less the quarter disc πr²/4, its centroid 4r/(3π)
 * from the arc's centre towards the axis.
 */
const revolvedCorner = (rc: number, r: number) => 2 * Math.PI * (r * r * (rc + r / 2) - ((Math.PI * r * r) / 4) * (rc + r - (4 * r) / (3 * Math.PI)))

function polygon(id: number, pts: [number, number][]): SketchFeature {
  return sketchOf(id, (s) => pts.forEach((p, i) => addEntity(s, { kind: 'line', a: p, b: pts[(i + 1) % pts.length] })))
}

/** The kernel made to refuse every round, as it does a chain it cannot make. */
async function refusing(): Promise<ReKernel> {
  const kernel = await kernelPromise
  vi.spyOn(kernel, 'filletTracked').mockImplementation(() => {
    throw new KernelError('Filleting: refused.')
  })
  return kernel
}

/** The base built, then again with a fillet on its edges `pick` takes. */
async function rounded(builder: Builder, base: Feature[], pick: (e: EdgeFingerprint) => boolean, radius: number, more: Partial<FilletFeature> = {}) {
  const first = await build(builder, base)
  const edges = first.bodies[0].topology.edges.map((e) => e.fingerprint).filter(pick)
  const fillet: FilletFeature = { id: FILLET, kind: 'fillet', name: 'Round', body: 2, edges, radius, chain: false, visible: true, ...more }
  const out = await build(builder, [...base, fillet])
  return { before: first.bodies[0], edges, out, result: out.results[out.results.length - 1], body: out.bodies[0] }
}

afterEach(() => vi.restoreAllMocks())

describe('a round built as a swept tool', () => {
  const box = rectangleSketch(1, 40, 20)
  const boxBase = [box, extrudeAll(2, box, 0, 10)]
  const topFront = (e: EdgeFingerprint) => e.kind === 'line' && near(e.mid[2], 10) && near(e.mid[1], 0)

  // An L, 30 by 30 with legs 10 thick, 20 high: its inside corner runs up at (10, 10).
  const l = polygon(1, [[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]])
  const lBase = [l, extrudeAll(2, l, 0, 20)]

  // A boss of radius 8 standing on the middle of a plate 40 square and 5 thick.
  const plate = rectangleSketch(1, 40, 40)
  const circle = sketchOf(3, (s) => addEntity(s, { kind: 'circle', c: [20, 20], r: 8 }))
  const bossBase = (top: number) => [plate, extrudeAll(2, plate, 0, 5), circle, extrudeAll(4, circle, 5, top, 'join', 2)]
  const foot = (e: EdgeFingerprint) => e.kind === 'circle' && near(e.mid[2], 5)

  it('cuts a convex straight edge: a box’s top edge', async () => {
    const builder = new Builder(await refusing())
    const { before, edges, out, result, body } = await rounded(builder, boxBase, topFront, 3, { swept: true })
    expect(edges).toHaveLength(1)
    expect(result.message).toBeUndefined()
    expect(result.status).toBe('ok')
    expect(result.note).toMatch(/kernel refused this round: it was built as a swept tool on its edge/)
    expect(result.edges).toEqual([{ kind: 'line', mid: edges[0].mid, length: 40 }])
    expect(out.bodies).toHaveLength(1)
    expect(body.closed).toBe(true)
    expect(Math.abs(body.volume - (8000 - corner(3) * 40)) / body.volume).toBeLessThan(1e-3)
    expect(body.volume).toBeCloseTo(8000 - corner(3) * 40, 3)
    // The six faces of the box and the arc, which alone is the round's own.
    const faces = body.topology.faces.map((f) => f.fingerprint)
    expect(faces).toHaveLength(before.topology.faces.length + 1)
    const arcs = faces.filter((f) => f.kind === 'cylinder')
    expect(arcs).toHaveLength(1)
    expect(arcs[0].radius).toBeCloseTo(3, 6)
    expect(faces.filter((f) => f.origin === FILLET)).toEqual(arcs)
    expect(faces.filter((f) => f.origin === 2)).toHaveLength(6)
    builder.dispose()
  })

  it('fills a concave straight edge: the inside corner of an L', async () => {
    const builder = new Builder(await refusing())
    const { before, result, body, out } = await rounded(builder, lBase, (e) => e.kind === 'line' && near(e.mid[0], 10) && near(e.mid[1], 10), 4, { swept: true })
    expect(result.message).toBeUndefined()
    expect(result.status).toBe('ok')
    expect(out.bodies).toHaveLength(1)
    expect(body.closed).toBe(true)
    expect(before.volume).toBeCloseTo(10000, 3)
    expect(body.volume).toBeCloseTo(10000 + corner(4) * 20, 3)
    const faces = body.topology.faces.map((f) => f.fingerprint)
    // The fill's ends are one with the L's two ends: only the arc is new.
    expect(faces).toHaveLength(before.topology.faces.length + 1)
    const own = faces.filter((f) => f.origin === FILLET)
    expect(own.map((f) => f.kind)).toEqual(['cylinder'])
    expect(own[0].radius).toBeCloseTo(4, 6)
    builder.dispose()
  })

  it('fills a circular edge the whole way round: a boss’s foot', async () => {
    const builder = new Builder(await refusing())
    const { before, result, body, out } = await rounded(builder, bossBase(15), foot, 3, { swept: true })
    expect(result.message).toBeUndefined()
    expect(result.status).toBe('ok')
    expect(out.bodies).toHaveLength(1)
    expect(body.closed).toBe(true)
    expect(body.volume - before.volume).toBeCloseTo(revolvedCorner(8, 3), 2)
    const own = body.topology.faces.map((f) => f.fingerprint).filter((f) => f.origin === FILLET)
    expect(own.map((f) => f.kind)).toEqual(['torus'])
    builder.dispose()
  })

  it('cuts a circular edge: a boss’s top rim', async () => {
    const builder = new Builder(await refusing())
    const { before, result, body } = await rounded(builder, bossBase(15), (e) => e.kind === 'circle' && near(e.mid[2], 15), 3, { swept: true })
    expect(result.message).toBeUndefined()
    expect(body.closed).toBe(true)
    // The same section turned inside the rim: the corner at 8, the arc's
    // centre at 5 — the quarter disc's centroid 4r/(3π) outwards of it.
    const taken = 2 * Math.PI * (9 * (8 - 1.5) - ((Math.PI * 9) / 4) * (5 + 4 / Math.PI))
    expect(before.volume - body.volume).toBeCloseTo(taken, 2)
    builder.dispose()
  })

  it('rounds an edge the kernel itself refuses: one with a pocket inside the round’s width', async () => {
    // No refusal forced: a pocket 10 long opens in the top 2 from the edge,
    // inside the 3 the round takes of the top, and the kernel does not
    // round the edge at R3.
    const pocket = rectangleSketch(3, 10, 6, [15, 2])
    const base = [...boxBase, pocket, extrudeAll(4, pocket, 5, 10, 'cut', 2)]
    const whole = (e: EdgeFingerprint) => topFront(e) && near(e.length, 40)
    const builder = new Builder(await kernelPromise)
    const plain = await rounded(builder, base, whole, 3)
    expect(plain.edges).toHaveLength(1)
    expect(plain.result.status).toBe('failed')
    expect(plain.body.volume).toBeCloseTo(plain.before.volume, 6)
    const swept = await rounded(builder, base, whole, 3, { swept: true })
    expect(swept.result.message).toBeUndefined()
    expect(swept.result.status).toBe('ok')
    expect(swept.result.note).toMatch(/built as a swept tool/)
    expect(swept.out.bodies).toHaveLength(1)
    expect(swept.body.closed).toBe(true)
    // The corner along the 40, less what of it the pocket had taken already:
    // over the pocket's 10, the section's last 1 of its 3 across the top —
    // ∫₀¹ (3 − √(9 − u²)) du = 3 − (√8/2 + 4.5·asin(1/3)).
    const inPocket = 3 - (Math.sqrt(8) / 2 + 4.5 * Math.asin(1 / 3))
    const taken = corner(3) * 40 - inPocket * 10
    expect(Math.abs(swept.before.volume - swept.body.volume - taken) / taken).toBeLessThan(1e-3)
    expect(swept.before.volume - swept.body.volume).toBeCloseTo(taken, 3)
    // The arc on either side of the pocket, both the round's own.
    const own = swept.body.topology.faces.map((f) => f.fingerprint).filter((f) => f.origin === FILLET)
    expect(own.length).toBeGreaterThanOrEqual(1)
    expect(own.every((f) => f.kind === 'cylinder' && Math.abs(f.radius! - 3) < 1e-6)).toBe(true)
    builder.dispose()
  })

  it('is the kernel’s own round where the kernel makes it', async () => {
    const builder = new Builder(await kernelPromise)
    const plain = await rounded(builder, boxBase, topFront, 3)
    const swept = await rounded(builder, boxBase, topFront, 3, { swept: true })
    expect(swept.result.status).toBe('ok')
    expect(swept.result.note).toBeUndefined()
    expect(swept.body.volume).toBeCloseTo(plain.body.volume, 9)
    expect(plain.body.volume).toBeCloseTo(8000 - corner(3) * 40, 3)
    builder.dispose()
  })

  it('refuses an edge it does not cover, saying which it does', async () => {
    // A half cylinder: its two straight edges lie between the flat side and the round one.
    const d = sketchOf(1, (s) => {
      addEntity(s, { kind: 'arc', c: [0, 0], r: 5, start: -Math.PI / 2, sweep: Math.PI })
      addEntity(s, { kind: 'line', a: [0, 5], b: [0, -5] })
    })
    const builder = new Builder(await refusing())
    const { edges, result, body, before } = await rounded(builder, [d, extrudeAll(2, d, 0, 10)], (e) => e.kind === 'line' && near(e.mid[2], 5) && near(e.mid[1], 5), 1, { swept: true })
    expect(edges).toHaveLength(1)
    expect(result.status).toBe('failed')
    expect(result.message).toMatch(/the swept way covers two cases: a straight edge between two flat faces, and a circular edge between a flat face square to an axis and a cylinder on that axis\. The edge at \(0\.000, 5\.000, 5\.000\) is neither/)
    expect(body.volume).toBeCloseTo(before.volume, 9)
    builder.dispose()
  })

  it('refuses a varying radius, and a radius that reaches the axis', async () => {
    const builder = new Builder(await refusing())
    vi.spyOn(await kernelPromise, 'filletRadii').mockImplementation(() => {
      throw new KernelError('Filleting: refused.')
    })
    const first = await build(builder, boxBase)
    const edge = first.bodies[0].topology.edges.map((e) => e.fingerprint).find(topFront)!
    const varying = await build(builder, [...boxBase, { id: FILLET, kind: 'fillet', name: 'Round', body: 2, edges: [], variable: [{ edge, radius: [1, 2] }], radius: 1, chain: false, swept: true, visible: true }])
    expect(varying.results[1].status).toBe('failed')
    expect(varying.results[1].message).toMatch(/the swept way rounds at one radius only/)
    // The rim of a boss of radius 8 rounded at 8: the arc would end on the axis.
    const dome = await rounded(builder, bossBase(15), (e) => e.kind === 'circle' && near(e.mid[2], 15), 8, { swept: true })
    expect(dome.result.status).toBe('failed')
    expect(dome.result.message).toMatch(/A round of 8 reaches the axis of the cylinder/)
    builder.dispose()
  })

  it('changes nothing without swept: the refused round fails', async () => {
    const builder = new Builder(await refusing())
    const { result, body, before } = await rounded(builder, boxBase, topFront, 3)
    expect(result.status).toBe('failed')
    expect(result.message).not.toMatch(/swept/)
    expect(result.note).toBeUndefined()
    expect(body.volume).toBeCloseTo(before.volume, 9)
    expect(body.topology.faces).toHaveLength(6)
    builder.dispose()
  })
})
