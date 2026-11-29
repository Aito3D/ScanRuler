// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { render, text } from './testRender.ts'
import type { JobSummary } from './useJournal.ts'

const { JobPicker, jobGroups, jobName } = await import('./JobPicker.tsx')

const job = (jobId: string, o: Partial<JobSummary> = {}): JobSummary => ({
  jobId, scan: null, status: 'done', stage: null, snapshots: 0, created: null, position: null, held: false, mode: 'fresh', attempts: 0, endReason: null,
  withinPct: null, tolerance: null, turns: 0, tokens: 0, criteriaMet: null, profile: null, runStarted: null, runEnded: null, model: null, auth: null, costUsd: null, ...o,
})

test('the picker lists running, then paused or held, queued, to review, finished; empty groups left out', () => {
  const groups = jobGroups([
    job('old-done', { runEnded: '2026-01-01T00:00:00Z' }),
    job('q2', { status: 'queued', position: 1 }),
    job('run-late', { status: 'running', runStarted: '2026-01-02T00:00:00Z' }),
    job('held', { status: 'queued', position: 0, held: true }),
    job('new-fail', { status: 'failed', runEnded: '2026-01-03T00:00:00Z' }),
    job('run-early', { status: 'running', runStarted: '2026-01-01T00:00:00Z' }),
    job('paused', { status: 'paused' }),
    job('q1', { status: 'queued', position: 0 }),
  ])
  assert.deepEqual(
    groups.map((g) => [g.key, g.jobs.map((j) => j.jobId)]),
    [['running', ['run-early', 'run-late']], ['paused', ['held', 'paused']], ['queued', ['q1', 'q2']], ['finished', ['new-fail', 'old-done']]],
  )
})

test('a job shows by its scan name; the closed picker shows the job open', () => {
  assert.equal(jobName('20261129T092821-embout_chaise'), 'embout chaise')
  const html = render(h(JobPicker, { jobs: [job('20261129T092821-embout_chaise', { status: 'running' })], value: '20261129T092821-embout_chaise', onPick: () => {} }))
  assert.match(html, /aria-haspopup="listbox" aria-expanded="false"/)
  assert.match(html, /class="jp-dot dot-running"/)
  assert.equal(text(html).replace('▾', '').trim(), 'embout chaise')
})
