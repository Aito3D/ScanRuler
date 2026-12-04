// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseKind, fitBand, type Fit } from '../src/core/regions.ts'

const f = (kind: Fit['kind'], sigma: number, radius = 10): Fit => ({ kind, sigma, radius })

test('the simplest fit within a tenth of the lowest is kept', () => {
  assert.equal(chooseKind([f('torus', 0.03), f('cone', 0.032), f('sphere', 0.2)], 0.05, 100)?.kind, 'cone')
  assert.equal(chooseKind([f('torus', 0.03), f('sphere', 0.033)], 0.05, 100)?.kind, 'sphere')
  assert.equal(chooseKind([f('torus', 0.03), f('cone', 0.034)], 0.05, 100)?.kind, 'torus')
})

test('no fit within the band, or none at all: freeform', () => {
  assert.equal(chooseKind([f('sphere', 0.06), f('cone', 0.2)], 0.05, 100), null)
  assert.equal(chooseKind([], 0.05, 100), null)
})

test('a radius past the part is no fit: a shallow patch is not a huge sphere', () => {
  assert.equal(chooseKind([f('sphere', 0.01, 400)], 0.05, 100), null)
  assert.equal(chooseKind([f('sphere', 0.01, 400), f('torus', 0.04, 30)], 0.05, 100)?.kind, 'torus')
})

test('the band without a noise reading is the floor', () => {
  assert.equal(fitBand(null), 0.05)
  assert.equal(+fitBand(0.04).toFixed(6), 0.12)
  assert.equal(chooseKind([f('sphere', NaN)], fitBand(null), 100), null)
})
