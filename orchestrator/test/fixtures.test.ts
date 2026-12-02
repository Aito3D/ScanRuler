// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { binaryStl, blockWithVaryingRound, syntheticFixtures, type Tri } from '../src/fixtures.ts'

/** Every edge used once each way: closed and consistently wound. */
function edgeBalance(tris: Tri[]): number {
  const key = (p: number[]) => p.map((v) => v.toFixed(5)).join(',')
  const count = new Map<string, number>()
  for (const t of tris) for (let i = 0; i < 3; i++) {
    const [a, b] = [key(t[i]), key(t[(i + 1) % 3])]
    count.set(`${a}|${b}`, (count.get(`${a}|${b}`) ?? 0) + 1)
  }
  let bad = 0
  for (const [k, n] of count) {
    const [a, b] = k.split('|')
    if (n !== 1 || count.get(`${b}|${a}`) !== 1) bad++
  }
  return bad
}

const volume = (tris: Tri[]) =>
  tris.reduce((s, [a, b, c]) => s + (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6, 0)

test('synthetic fixtures are closed, outward wound and the right size', () => {
  const [blk, shaft, plate] = syntheticFixtures()
  for (const f of [blk, shaft, plate]) assert.equal(edgeBalance(f.tris), 0, `${f.name} is watertight`)
  // The hole's wall is a polygon inscribed in the circle, so a hair more material than the nominal.
  const plateNominal = 60 * 40 * 8 - Math.PI * 25 * 8
  assert.ok(Math.abs(volume(plate.tris) / plateNominal - 1) < 0.005, `plate volume ${volume(plate.tris)} vs ${plateNominal}`)
  assert.ok(Math.abs(volume(blk.tris) - 40 * 20 * 12) < 40, `block volume ${volume(blk.tris)}`)
  const shaftNominal = Math.PI * (15 ** 2 * 10 + 8 ** 2 * 15)
  assert.ok(Math.abs(volume(shaft.tris) / shaftNominal - 1) < 0.01, `shaft volume ${volume(shaft.tris)} vs ${shaftNominal}`)
})

test('binary STL has the header, count and 50 bytes a triangle', () => {
  const tris = syntheticFixtures()[0].tris
  const stl = binaryStl(tris)
  assert.equal(stl.length, 84 + 50 * tris.length)
  assert.equal(Buffer.from(stl).readUInt32LE(80), tris.length)
})

test('the block with a varying round is closed, outward wound, and has lost what its two rounds take', () => {
  const tris = blockWithVaryingRound(80, 40, 20, 2, 6, 4)
  assert.equal(edgeBalance(tris), 0, 'watertight')
  // A round of radius r takes (1 − π/4)·r² off a square corner's section; along x that is r² integrated:
  // 80·4² for the even one, 80·(2² + 2·6 + 6²)/3 for the one running from 2 to 6.
  const nominal = 80 * 40 * 20 - (1 - Math.PI / 4) * (80 * 16 + (80 * (4 + 12 + 36)) / 3)
  assert.ok(Math.abs(volume(tris) / nominal - 1) < 0.001, `volume ${volume(tris)} vs ${nominal}`)
  // The front round's radius at each end, read off the top face's rim: y of the first top point at x = 0 and x = 80.
  const top = (x: number) => Math.min(...tris.flat().filter((p) => Math.abs(p[0] - x) < 1e-9 && Math.abs(p[2] - 20) < 1e-9).map((p) => p[1]))
  assert.ok(Math.abs(top(0) - 2) < 1e-9 && Math.abs(top(80) - 6) < 1e-9, `rim at ${top(0)} and ${top(80)}`)
  assert.equal(syntheticFixtures().at(-1)!.name, 'block-varying-round')
})
