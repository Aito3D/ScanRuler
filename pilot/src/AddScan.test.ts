// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/AddScan.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render } from './testRender.ts'

const { AddScan, SCAN_EXTENSIONS } = await import('./AddScan.tsx')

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
