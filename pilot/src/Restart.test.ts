// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Restart.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { emptyJobState } from '../../shared/src/jobState.ts'
import { render } from './testRender.ts'

const { Restart } = await import('./Restart.tsx')

test('an ended job offers a restart from its scan, only with the queue running', () => {
  const state = { ...emptyJobState(), jobId: 'j1', status: 'failed' as const }
  assert.match(render(h(Restart, { jobId: 'j1', state, serving: true })), /^<button class="icon-btn" title="Run this job again from its scan, with another brief, tolerance profile or AI model" aria-label="Restart…"><svg class="icon"/)
  assert.match(render(h(Restart, { jobId: 'j1', state, serving: false })), /<button class="icon-btn" disabled="" title="Restarting a job needs the queue[^"]*" aria-label="Restart…">/)
})

test('a running job offers it too; once asked, the button says the restart waits for the run to stop', () => {
  const state = { ...emptyJobState(), jobId: 'j1', status: 'running' as const }
  assert.match(render(h(Restart, { jobId: 'j1', state, serving: true })), /<button class="icon-btn" title="Run this job again[^"]*" aria-label="Restart…">/)
  assert.match(render(h(Restart, { jobId: 'j1', state: { ...state, restartRequested: {} }, serving: true })), /<button class="icon-btn" disabled="" title="Restart asked: [^"]*" aria-label="Restart…">/)
})
