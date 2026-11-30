// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/profileExport.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { profileDxf, profileName, profileSvg } from './profileExport.ts'
import type { Profile } from './SectionProfile.tsx'

/** A 40 × 12 rectangle as the model, its top edge on the scan. */
const rect: Profile = {
  model: new Float32Array([0, 0, 40, 0, 40, 0, 40, 12, 40, 12, 0, 12, 0, 12, 0, 0]),
  scan: new Float32Array([0, 12.1, 40, 12.1]),
  axes: ['X', 'Y'],
  // As the view writes it: the axis, then the place.
  at: 'Z 5.000',
}

test('the DXF has one LINE per segment on its layer, and the overall width and height', () => {
  const dxf = profileDxf(rect).split('\n')
  const layers = dxf.flatMap((v, i) => (v === 'LINE' ? [dxf[i + 2]] : []))
  assert.equal(layers.filter((l) => l === 'MODEL').length, 4)
  assert.equal(layers.filter((l) => l === 'SCAN').length, 1)
  assert.equal(layers.filter((l) => l === 'DIMENSIONS').length, 6)
  const texts = dxf.flatMap((v, i) => (v === 'TEXT' ? [dxf[dxf.indexOf('1', i) + 1]] : []))
  assert.deepEqual(texts, ['40', '12.1'])
  assert.equal(dxf.at(-2), 'EOF')
  assert.equal(dxf.length % 2, 1, 'group code and value pairs, then the closing newline')
})

test('the SVG is at true scale, v upwards', () => {
  const svg = profileSvg(rect)
  const [, w] = svg.match(/width="([\d.]+)mm"/)!
  assert.ok(Number(w) > 40 && Number(w) < 80, w)
  assert.match(svg, /M40 -12L0 -12/)
  assert.match(svg, />40<\/text>/)
  assert.match(svg, />12\.1<\/text>/)
})

test('nothing cut, nothing to write', () => {
  const empty = { ...rect, model: null, scan: new Float32Array(0) }
  assert.equal(profileSvg(empty), '')
  assert.equal(profileDxf(empty), '')
})

test('the file name says the plane', () => assert.equal(profileName(rect), 'section-XY-at-5.000'))
