// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/regions.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import * as THREE from 'three'
import type { ScanRegion } from '../../shared/src/journal.ts'
import { GREY, regionColor } from './scene.ts'
import { render } from './testRender.ts'
import { hasRegions } from './util.ts'
import type { JournalEvent } from '../../shared/src/journal.ts'

const { ColorMenu, colorings, regionLine, RegionsLegend } = await import('./ViewerPanels.tsx')

const region = (id: number, type: ScanRegion['type'], more: Partial<ScanRegion> = {}): ScanRegion => ({ id, type, sigma: 0.01, area: 10, box: { min: [0, 0, 0], max: [1, 1, 1] }, from: [id], ...more })
const hsl = (g: ScanRegion | undefined) => regionColor(g, new THREE.Color()).getHSL({ h: 0, s: 0, l: 0 })

test('one hue per type, shades apart within a type, grey for no region', () => {
  const out = new THREE.Color()
  assert.equal(regionColor(undefined, out), out, 'writes into the colour given')
  assert.ok(out.equals(GREY))
  const [a, b, cone] = [hsl(region(1, 'plane')), hsl(region(2, 'plane')), hsl(region(3, 'cone'))]
  assert.ok(Math.abs(a.h - b.h) < 0.01, 'two planes: one hue')
  assert.ok(Math.abs(a.l - b.l) > 0.03, 'told apart by their shade')
  assert.ok(Math.abs(a.h - cone.h) > 0.05, 'a cone is another hue')
  const hues = (['plane', 'cylinder', 'cone', 'sphere', 'torus', 'freeform'] as const).map((type) => hsl(region(1, type)).h.toFixed(2))
  assert.equal(new Set(hues).size, 6, 'every type its own hue')
})

test('the line of a region says its type and its sizes', () => {
  assert.equal(regionLine(region(1, 'cone', { halfAngleDeg: 12, sigma: 0.03 })), 'Cone · half-angle 12.0° · σ 0.03')
  assert.equal(regionLine(region(1, 'cylinder', { radius: 9.2, sigma: 0.02 })), 'Cylinder · Ø 18.40 · σ 0.02')
  assert.equal(regionLine(region(1, 'torus', { radius: 20, minor: 3, sigma: 0.04 })), 'Torus · R 20.00 · r 3.00 · σ 0.04')
  assert.equal(regionLine(region(1, 'sphere', { radius: 10 })), 'Sphere · Ø 20.00 · σ 0.01')
  assert.equal(regionLine(region(1, 'plane')), 'Plane · σ 0.01')
  assert.equal(regionLine(region(1, 'freeform', { along: [0, 0, 1] })), 'Freeform · extruded profile')
  assert.equal(regionLine(region(1, 'freeform')), 'Freeform')
})

test('Regions is offered among the colourings only when the job has them', () => {
  assert.deepEqual(colorings(true), ['none', 'deviation', 'thickness', 'regions'])
  assert.deepEqual(colorings(false), ['none', 'deviation', 'thickness'])
  // The button shows the map last chosen: regions last shown on a job that has none falls back to the deviation.
  const button = (regions: boolean) => render(h(ColorMenu, { color: 'none', last: 'regions', set: () => {}, regions }))
  assert.match(button(true), /Regions/)
  assert.doesNotMatch(button(false), /Regions/)
  assert.match(button(false), /Deviation map/)
})

test('a job has regions once its analysis says it left some', () => {
  const analysis = (regions?: number) => ({ seq: 1, ts: '', type: 'analysis.created', data: { graph: {}, ms: 1, ...(regions ? { regions } : {}) } }) as unknown as JournalEvent
  assert.equal(hasRegions([]), false)
  assert.equal(hasRegions([analysis()]), false, 'a job made before regions were read')
  assert.equal(hasRegions([analysis(), analysis(4)]), true)
})

test('the key of the regions: each type on the part, with how many', () => {
  const html = render(h(RegionsLegend, { regions: [region(1, 'plane'), region(2, 'plane'), region(3, 'torus')] }))
  assert.match(html, /Plane<\/span><span[^>]*>2</)
  assert.match(html, /Torus<\/span><span[^>]*>1</)
  assert.doesNotMatch(html, /Cone/)
})
