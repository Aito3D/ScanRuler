// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/AddScan.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render } from './testRender.ts'

const { AddScan, CheckNote, SCAN_EXTENSIONS, checkLine } = await import('./AddScan.tsx')

test('without the queue the button is off and says how to get it', () => {
  const html = render(h(AddScan, { serving: false, onAdded: () => {} }))
  assert.match(html, /^<button class="primary add-scan" disabled="" title="To add scans from the window, start Eitri with “eitri serve”"><svg[^>]*>[\s\S]*?<\/svg> Scan<\/button>/)
})

test('with the queue the button is on; the file picker takes several scans of the known kinds; no dialog yet', () => {
  const html = render(h(AddScan, { serving: true, onAdded: () => {} }))
  assert.match(html, /^<button class="primary add-scan" title="Add a scan to process \(or drop the file anywhere in the window\)">/)
  assert.deepEqual(SCAN_EXTENSIONS, ['.stl', '.ply', '.obj'])
  assert.match(html, /<input type="file" accept=".stl,.ply,.obj" multiple="" hidden=""\/>/)
  assert.doesNotMatch(html, /role="dialog"|drop-veil|role="alert"|Sending/)
})

test('the check reads as one line, and warns only about what is wrong', () => {
  const ok = { triangles: 1234567, size: [40, 20, 12] as [number, number, number], openEdges: 0, nonManifold: 0, pieces: 1, units: null }
  assert.deepEqual(checkLine(ok), { line: '1,234,567 triangles · 40.0 × 20.0 × 12.0 mm · closed', warnings: [] })
  const bad = checkLine({ ...ok, size: [0.04, 0.02, 0.012], openEdges: 3, pieces: 2, units: 'metres' })
  assert.match(bad.line, /· open$/)
  assert.deepEqual(bad.warnings, ['Largest side 0.0400: the file looks like it is in metres, not millimetres', '3 open edges: the scan has holes', '2 loose pieces: stray fragments, or several parts in one file'])
})

test('sides read with three figures when small, and a scan likely in inches says the size in millimetres', () => {
  const ok = { triangles: 12, size: [5, 2.5, 1] as [number, number, number], openEdges: 0, nonManifold: 0, pieces: 1, units: 'inches' as const }
  assert.deepEqual(checkLine(ok), { line: '12 triangles · 5.00 × 2.50 × 1.00 mm · closed', warnings: ['Largest side 5.00: small for millimetres; if the file is in inches, the part is 127.0 mm'] })
  assert.match(checkLine({ ...ok, size: [12000, 1, 1], units: 'huge' }).warnings[0], /^Largest side 12000\.0:/)
})

test('a file not checked says why: its format, its size, or that it could not be read', () => {
  assert.match(render(h(CheckNote, { check: null })), /only STL files are checked/)
  assert.match(render(h(CheckNote, { check: 'big' })), /Not checked: over 150\.0 MB/)
  assert.match(render(h(CheckNote, { check: 'failed' })), /Could not be read/)
})

test('the job is given the brief, then each question with the chosen answer, within 4000 characters', async () => {
  const { briefOf } = await import('./AddScan.tsx')
  assert.equal(briefOf(' Cache de pompe. ', [{ question: 'Symétrique en X = 0 ?', options: ['oui', 'non'], answer: 'non' }]), 'Cache de pompe.\nSymétrique en X = 0 ? non')
  assert.equal(briefOf('', []), '')
  assert.equal(briefOf('x'.repeat(3990), [{ question: 'Arêtes ?', options: ['0,2 mm', 'aucun'], answer: '0,2 mm' }]).length, 4000)
})
