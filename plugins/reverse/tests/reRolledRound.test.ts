// SPDX-License-Identifier: AGPL-3.0-only
// A round the kernel refuses on an edge neither exact sweep fits, built
// rolled (`swept` on a fillet, rollingBall.ts): the straight edge between a
// flat face and a cylinder at one radius, against the kernel's own round;
// the arc on top of a half cylinder and the foot of a D-shaped boss at a
// radius running along them, against the volume a ball rolled round the
// arc sweeps out — which the kernel's own variable round misses by a
// percent or two: its radius does not run evenly along the arc.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Builder } from '../core/build'
import type { Feature, FilletFeature } from '../core/features'
import type { EdgeFingerprint } from '../core/topo'
import { ReKernel } from '../core/kernel'
import { KernelError } from '../core/kernelOps'
import { addEntity } from '../core/sketch'
import { build, extrudeAll, rectangleSketch, sketchOf } from './reKit'

const kernelPromise = ReKernel.load()
const FILLET = 9
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

afterEach(() => vi.restoreAllMocks())

/** A D: a half disc of radius 5 on the y axis, its flat side on x = 0 (at `x0`, `y0`). */
const dSketch = (id: number, x0 = 0, y0 = 0) => sketchOf(id, (s) => {
  addEntity(s, { kind: 'arc', c: [x0, y0], r: 5, start: -Math.PI / 2, sweep: Math.PI })
  addEntity(s, { kind: 'line', a: [x0, y0 + 5], b: [x0, y0 - 5] })
})
const halfCylinder: Feature[] = [dSketch(1), extrudeAll(2, dSketch(1), 0, 10)]
const plate = rectangleSketch(1, 30, 30, [-15, -15])
const dBoss: Feature[] = [plate, extrudeAll(2, plate, 0, 5), dSketch(3), extrudeAll(4, dSketch(3), 5, 15, 'join', 2)]

/** The body before, the kernel's own round, then the round with the kernel made to refuse it, built swept. */
async function againstKernel(base: Feature[], pick: (e: EdgeFingerprint) => boolean, round: (edge: EdgeFingerprint) => Partial<FilletFeature>) {
  const kernel = await kernelPromise
  const own = new Builder(kernel)
  const first = await build(own, base)
  const edge = first.bodies[0].topology.edges.map((e) => e.fingerprint).filter(pick)
  expect(edge).toHaveLength(1)
  const fillet: FilletFeature = { id: FILLET, kind: 'fillet', name: 'Round', body: 2, edges: [], radius: 1, chain: false, visible: true, ...round(edge[0]) }
  const theirs = await build(own, [...base, fillet])
  own.dispose()
  vi.spyOn(kernel, 'filletTracked').mockImplementation(() => {
    throw new KernelError('Filleting: refused.')
  })
  vi.spyOn(kernel, 'filletRadii').mockImplementation(() => {
    throw new KernelError('Filleting: refused.')
  })
  const builder = new Builder(kernel)
  const out = await build(builder, [...base, { ...fillet, swept: true }])
  builder.dispose()
  return { before: first.bodies[0], kernel: theirs.bodies[0], kernelResult: theirs.results.at(-1)!, result: out.results.at(-1)!, body: out.bodies[0], bodies: out.bodies.length }
}

/** The share of the expected volume the rolled round's comes within. */
const SHARE = 1e-4

/** The fillet's own faces, and the body otherwise as it was: the tool's sides and ends are gone. */
function expectRound(r: Awaited<ReturnType<typeof againstKernel>>) {
  expect(r.result.message).toBeUndefined()
  expect(r.result.status).toBe('ok')
  expect(r.result.note).toMatch(/built as a swept tool/)
  expect(r.bodies).toBe(1)
  expect(r.body.closed).toBe(true)
  expect(r.body.topology.faces.filter((f) => f.fingerprint.origin === FILLET)).toHaveLength(1)
  expect(r.body.topology.faces.length).toBe(r.before.topology.faces.length + 1)
}

/**
 * The volume between a square corner running round an arc of radius 5
 * over half a turn and a round whose radius runs evenly from r0 to r1:
 * by Pappus, slice by slice, the corner's area (1 − π/4)·r² at its
 * centroid's distance from the axis — 5 less (convex, inside the cylinder)
 * or more (concave, outside it) the centroid's (10 − 3π)/(3(4 − π))·r in
 * from the corner.
 */
function roundRoundArc(r0: number, r1: number, side: 1 | -1): number {
  return lawRoundArc((t) => r0 + (r1 - r0) * t, side)
}

/** The same at a radius r(t) over the share of the half turn from `from` to `to`. */
function lawRoundArc(r: (t: number) => number, side: 1 | -1, from = 0, to = 1, n = 20000): number {
  const k = (10 - 3 * Math.PI) / (3 * (4 - Math.PI))
  let v = 0
  for (let i = 0; i < n; i++) {
    const ri = r(from + ((to - from) * (i + 0.5)) / n)
    v += (1 - Math.PI / 4) * ri * ri * (5 + side * k * ri) * ((Math.PI * (to - from)) / n)
  }
  return v
}

/** r at t on a law of [t, r] points, straight between them. */
const onLaw = (law: [number, number][]) => (t: number) => {
  const i = Math.max(1, law.findIndex(([u]) => u >= t))
  const [t0, r0] = law[i - 1]
  const [t1, r1] = law[i]
  return r0 + ((t - t0) / (t1 - t0)) * (r1 - r0)
}

describe('a round rolled where neither exact sweep fits', () => {
  it('cuts the straight edge between a flat face and a cylinder as the kernel rounds it', async () => {
    const r = await againstKernel(halfCylinder, (e) => e.kind === 'line' && near(e.mid[0], 0) && near(e.mid[1], 5), (edge) => ({ edges: [edge], radius: 1 }))
    expectRound(r)
    expect(r.kernelResult.status).toBe('ok')
    const theirs = r.before.volume - r.kernel.volume
    expect(Math.abs(r.before.volume - r.body.volume - theirs) / theirs).toBeLessThan(SHARE)
  })

  it('cuts the arc on top of a half cylinder at a radius running from 0.5 to 1.5', async () => {
    const r = await againstKernel(halfCylinder, (e) => e.kind === 'circle' && near(e.mid[2], 10), (edge) => ({ variable: [{ edge, radius: [0.5, 1.5] }] }))
    expectRound(r)
    const taken = roundRoundArc(0.5, 1.5, -1)
    expect(Math.abs(r.before.volume - r.body.volume - taken) / taken).toBeLessThan(SHARE)
    // The kernel's own round of the same, a percent and more off.
    expect(Math.abs(r.before.volume - r.kernel.volume - taken) / taken).toBeGreaterThan(0.01)
  })

  it('fills the foot of a D-shaped boss round its arc at a radius running from 1 to 2', async () => {
    const r = await againstKernel(dBoss, (e) => e.kind === 'circle' && near(e.mid[2], 5), (edge) => ({ variable: [{ edge, radius: [1, 2] }] }))
    expectRound(r)
    const added = roundRoundArc(1, 2, 1)
    expect(Math.abs(r.body.volume - r.before.volume - added) / added).toBeLessThan(SHARE)
  })

  it('fills the foot of a D-shaped boss at radii read at places along it: 1, 2 in the middle, 1', async () => {
    const r = await againstKernel(dBoss, (e) => e.kind === 'circle' && near(e.mid[2], 5), (edge) => ({ variable: [{ edge, radius: [1, 1], law: [[0.5, 2]] }] }))
    expectRound(r)
    const added = lawRoundArc(onLaw([[0, 1], [0.5, 2], [1, 1]]), 1)
    // The loft, smooth through its sections, rounds the law's bend at 2: within a thousandth, not SHARE.
    expect(Math.abs(r.body.volume - r.before.volume - added) / added).toBeLessThan(1e-3)
  })

  it('fades a round out partway along its edge and stops it short of the 0, on a concave edge and a convex one', async () => {
    const law: [number, number][] = [[0, 2], [0.6, 2], [1, 0]]
    // Stopped where the radius has fallen to 0.3 of the 2 it fell from: t = 0.6 + 0.4 × 0.7.
    const stop = 0.88
    for (const [base, pick, side] of [
      [dBoss, (e: EdgeFingerprint) => e.kind === 'circle' && near(e.mid[2], 5), 1],
      [halfCylinder, (e: EdgeFingerprint) => e.kind === 'circle' && near(e.mid[2], 10), -1],
    ] as const) {
      const r = await againstKernel(base, pick, (edge) => ({ variable: [{ edge, radius: [2, 0], law: [[0.6, 2]] }] }))
      expectRound(r)
      // More than the round at its full 2 alone, less than the round to where it stops with no bite into the faces.
      const delta = Math.abs(r.body.volume - r.before.volume)
      expect(delta).toBeGreaterThan(lawRoundArc(onLaw(law), side, 0, 0.6))
      expect(delta).toBeLessThan(lawRoundArc(onLaw(law), side, 0, stop))
    }
  })

  it('refuses a round that runs out and starts again along its edge', async () => {
    const r = await againstKernel(dBoss, (e) => e.kind === 'circle' && near(e.mid[2], 5), (edge) => ({ variable: [{ edge, radius: [1, 1], law: [[0.5, 0]] }] }))
    expect(r.result.status).toBe('failed')
    expect(r.result.message).toMatch(/runs out and starts again/)
    expect(r.body.volume).toBeCloseTo(r.before.volume, 9)
  })
})
