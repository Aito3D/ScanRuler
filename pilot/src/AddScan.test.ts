// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/AddScan.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render } from './testRender.ts'

const { AddScan, SCAN_EXTENSIONS, checkLine } = await import('./AddScan.tsx')

test('without the queue the button is off and says how to get it', () => {
  const html = render(h(AddScan, { serving: false, onAdded: () => {} }))
  assert.match(html, /^<button class="primary add-scan" disabled="" title="To add scans from the window, start Eitri with “eitri serve”"><svg[^>]*>[\s\S]*?<\/svg> Scan<\/button>/)
})

test('with the queue the button is on; the file picker takes several scans of the known kinds; no dialog yet', () => {
  const html = render(h(AddScan, { serving: true, onAdded: () => {} }))
  assert.match(html, /^<button class="primary add-scan" title="Add a scan to process \(or drop the file anywhere in the window\)">/)
  assert.deepEqual(SCAN_EXTENSIONS, ['.stl', '.ply', '.obj', '.3mf'])
  assert.match(html, /<input type="file" accept=".stl,.ply,.obj,.3mf" multiple="" hidden=""\/>/)
  assert.doesNotMatch(html, /role="dialog"|drop-veil|role="alert"|Sending/)
})

test('the check reads as one line, and warns only about what is wrong', () => {
  const ok = { triangles: 1234567, size: [40, 20, 12] as [number, number, number], openEdges: 0, nonManifold: 0, pieces: 1, units: null }
  assert.deepEqual(checkLine(ok), { line: '1,234,567 triangles · 40.0 × 20.0 × 12.0 mm · closed', warnings: [] })
  const bad = checkLine({ ...ok, size: [0.04, 0.02, 0.012], openEdges: 3, pieces: 2, units: 'metres' })
  assert.match(bad.line, /· open$/)
  assert.deepEqual(bad.warnings, ['Largest side 0.0400: the file looks like it is in metres, not millimetres', '3 open edges: the scan has holes', '2 loose pieces: stray fragments, or several parts in one file'])
})
