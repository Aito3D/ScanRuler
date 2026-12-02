// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { excusePlaces } from '../src/core/criteria.ts'

test('places the person asked for are excused; the agent alone excuses only excess', () => {
  const box = (c: number[]) => ({ min: c.map((v) => v - 1), max: c.map((v) => v + 1) })
  const places = [
    { kind: 'excess', maxDepth: 6, maker: 'Plate', box: box([10, 0, 0]) }, // restored corner, declared by the agent
    { kind: 'missing', maxDepth: 3, maker: 'Plate', box: box([50, 0, 0]) }, // declared too, but missing: held
    { kind: 'missing', maxDepth: 2, maker: 'Boss', box: box([0, 50, 0]) }, // under a region note
    { kind: 'off', maxDepth: 2, maker: 'Clip', box: box([0, 0, 90]) }, // a feature note names its maker
    { kind: 'excess', maxDepth: 4, maker: 'Rib', box: box([-40, 0, 0]) }, // nobody spoke of it
    { kind: 'missing', maxDepth: 2, maker: 'Wall', box: { min: [-30, 56, -1], max: [30, 58, 1] } }, // reaches into the region, mostly outside it
  ]
  const { held, excused } = excusePlaces(places, {
    regions: [{ point: [0, 53, 0], radius: 5, why: 'note' }],
    features: [{ feature: 'Clip', why: 'feature note' }],
    deliberate: [{ at: [12, 0, 0], why: 'brief: repair the corner' }, { at: [50, 0, 0], why: 'flat' }],
  })
  assert.deepEqual(excused.map((p) => p.why), ['brief: repair the corner', 'note', 'feature note'])
  assert.deepEqual(held.map((p) => p.maker), ['Plate', 'Rib', 'Wall'])
})

test('a place the agent explains is named beside the verdict and stays held against the model', () => {
  const box = (c: number[]) => ({ min: c.map((v) => v - 1), max: c.map((v) => v + 1) })
  const places = [
    { kind: 'missing', maxDepth: 0.8, maker: 'Arm', box: box([-3, -15, -2]) }, // the arm wall leans on this part
    { kind: 'excess', maxDepth: 0.6, maker: 'Cam', box: box([12, -5, -8]) }, // nobody spoke of it
  ]
  const { held, excused, explained } = excusePlaces(places, { regions: [], features: [], deliberate: [], explained: [{ at: [-3, -15.5, -2], why: 'wall leans 3° inward: warp, modelled true' }] })
  assert.equal(excused.length, 0)
  assert.deepEqual(held.map((p) => p.maker), ['Arm', 'Cam'], 'both still count')
  assert.deepEqual(explained.map((p) => [p.maker, p.why]), [['Arm', 'wall leans 3° inward: warp, modelled true']])
  assert.deepEqual(excusePlaces(places, { regions: [], features: [], deliberate: [] }).explained, [], 'none said, none listed')
})
