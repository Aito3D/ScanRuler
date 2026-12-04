// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Queue.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { render, text } from './testRender.ts'
import type { JobSummary } from './useJournal.ts'

const { QueueView } = await import('./Queue.tsx')

const job = (jobId: string, o: Partial<JobSummary> = {}): JobSummary => ({
  jobId, scan: `${jobId}.stl`, status: 'queued', stage: null, snapshots: 0, created: null, position: null, held: false, mode: 'fresh', attempts: 0, endReason: null,
  withinPct: null, tolerance: null, turns: 0, tokens: 0, criteriaMet: null, profile: null, runStarted: null, runEnded: null, model: null, auth: null, costUsd: null, ...o,
})
const queue = (jobs: JobSummary[], paused: string | null = null) => render(h(QueueView, { jobs, paused, onOpen: () => {} }))
/** Each row's cells, as text. */
const rows = (html: string) => [...html.matchAll(/<tr[^>]*>(<td[\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1]).trim()))
const rowOf = (html: string, jobId: string) => html.match(new RegExp(`<tr[^>]*>(?:(?!</tr>).)*>${jobId}<(?:(?!</tr>).)*</tr>`))?.[0] ?? ''

test('no jobs: the empty message, no table', () => {
  const html = queue([])
  assert.match(html, /No jobs\. Add a scan with the Scan button/)
  assert.doesNotMatch(html, /<table>/)
  assert.doesNotMatch(html, /Queue paused/)
})

test('a paused queue says why, in words, with a resume button', () => {
  assert.match(text(queue([], 'credit exhausted')), /Queue paused: API credit exhausted\. Resume the queue/)
  assert.match(text(queue([], 'disk full')), /Queue paused: disk full\./)
})

test('queued jobs come first in run order, then the rest as listed', () => {
  const html = queue([job('d', { status: 'done', criteriaMet: true }), job('b', { position: 1 }), job('a', { position: 0 }), job('f', { status: 'failed', endReason: 'cancelled by the person' })])
  assert.match(html, /<th>Rank<\/th><th>Job<\/th><th>Status<\/th><th>Fit<\/th><th>Passes<\/th><th>Criteria<\/th><th>Duration<\/th><th>Tokens<\/th><th>AI<\/th><th><\/th>/)
  assert.deepEqual(
    rows(html).map((r) => r.slice(0, 3)),
    [['1', 'a', 'Queued'], ['2', 'b', 'Queued'], ['', 'd', 'Done'], ['', 'f', 'Failed cancelled']],
  )
  // The first can't go up, the last queued can't go down; queued jobs cancel, ended ones re-queue or delete.
  assert.match(rowOf(html, 'a'), /<button disabled="" title="Move up" aria-label="Move up">↑<\/button><button title="Move down" aria-label="Move down">↓<\/button><button title="Keep it in the queue[^"]*">Hold<\/button><button>Cancel<\/button>/)
  assert.match(rowOf(html, 'b'), /<button title="Move up" aria-label="Move up">↑<\/button><button disabled="" title="Move down" aria-label="Move down">↓<\/button>/)
  assert.match(rowOf(html, 'd'), /<button>Re-queue<\/button><button class="hold danger" style="--hold:1000ms" title="Deletes the job, its STEP, report and project, and the scan the queue took — hold for a second">Delete<\/button>/)
  assert.doesNotMatch(rowOf(html, 'd'), /Cancel|↑/)
})

test('a running job: its stage, its run time ticking, pause and cancel', () => {
  const html = queue([job('r', { status: 'running', stage: 'build', attempts: 2, runStarted: new Date(Date.now() - 75_000).toISOString(), endReason: 'stopped by the person' })])
  const [cells] = rows(html)
  assert.equal(cells[2], 'Running Build')
  assert.equal(cells[4], '2')
  assert.match(cells[6], /^1:1[56]$/)
  assert.match(rowOf(html, 'r'), /<button>Pause<\/button>(?:(?!<button).)*<button>Cancel<\/button><\/div>/)
  assert.doesNotMatch(rowOf(html, 'r'), /Re-queue|Delete|Resume/)
  const paused = rowOf(queue([job('p', { status: 'paused', stage: 'build' })]), 'p')
  assert.match(paused, /<button>Resume<\/button>/)
  assert.doesNotMatch(paused, /<button>Pause<\/button>/)
  assert.doesNotMatch(rowOf(queue([job('q', { status: 'queued', position: 0 })]), 'q'), /Pause|Resume/, 'a queued job has no run to pause')
})

test('an ended run shows its duration, fit, criteria, tokens, cost and agent', () => {
  const html = queue([
    job('d', { status: 'done', runStarted: '2026-01-01T10:00:00Z', runEnded: '2026-01-01T11:02:05Z', withinPct: 87.54, tolerance: 0.1, criteriaMet: false, tokens: 1500, turns: 7, costUsd: 0.5, auth: 'api_key', model: 'claude-x', endReason: 'approved' }),
    job('n', { status: 'needs_review', criteriaMet: true }),
  ])
  const [d, n] = rows(html)
  assert.deepEqual(d.slice(1, 9), ['d', 'Done approved by you', '87.5% within ±0.10 mm', '0', '✗ not met', '1:02:05', '1.5 k · 7 turns · $0.50', 'claude-x · API credits'])
  // A done job's ordinary end reason is not repeated; nothing measured shows as dashes.
  assert.deepEqual(n.slice(1, 9), ['n', 'Needs review', '—', '0', '✓ met', '—', '—', 'Default · Claude subscription'])
  assert.match(rowOf(html, 'd'), /<td class="warn">✗ not met<\/td>/)
  assert.match(rowOf(html, 'n'), /<td class="ok">✓ met<\/td>/)
})

test('a correction pass waiting is marked; a status the window does not know shows as sent', () => {
  const html = queue([job('c', { position: 0, mode: 'correction' }), job('w', { status: 'weird' })])
  assert.equal(rows(html)[0][1], 'c · correction')
  assert.equal(rows(html)[1][2], 'weird')
})

test('a scan still being sent shows its file name, no link and no actions', () => {
  const html = queue([job('sending:0:part.stl', { status: 'sending', scan: 'part.stl' })])
  const [cells] = rows(html)
  assert.deepEqual(cells.slice(1, 3), ['part.stl', 'Sending…'])
  assert.doesNotMatch(html, /class="link"/)
  assert.match(html, /<div class="row-actions" hidden="">/)
})

test('a long queue draws every job', () => {
  const jobs = Array.from({ length: 300 }, (_, i) => job(`j${i}`, { position: i }))
  const r = rows(queue(jobs))
  assert.equal(r.length, 300)
  assert.equal(r[299][0], '300')
  assert.match(rowOf(queue(jobs), 'j299'), /disabled="" title="Move down" aria-label="Move down"/)
})

test('a queued job holds; one on hold says so and releases', () => {
  assert.match(rowOf(queue([job('a', { position: 0 })]), 'a'), /<button title="Keep it in the queue[^"]*">Hold<\/button>/)
  const html = rowOf(queue([job('a', { position: 0, held: true })]), 'a')
  assert.match(html, /on hold/)
  assert.match(html, /<button title="Let the queue start it in its turn">Release<\/button>/)
})

test('a live row says what the run is carrying out, and offers only what still makes sense', () => {
  const html = queue([
    job('s', { status: 'running', control: 'stopping' }),
    job('v', { status: 'running', control: 'accepted' }),
    job('w', { status: 'paused', control: 'waiting' }),
    job('r', { status: 'running', control: null }),
  ])
  assert.match(text(rowOf(html, 's')), /Running.*· stopping/)
  assert.doesNotMatch(rowOf(html, 's'), />Pause<|>Cancel</)
  assert.match(text(rowOf(html, 'v')), /· validated, exporting/)
  assert.doesNotMatch(rowOf(html, 'v'), />Pause<|>Cancel</)
  // Waiting for a slot: no second Resume, but it can still be cancelled.
  assert.match(text(rowOf(html, 'w')), /· waiting for a free slot/)
  assert.doesNotMatch(rowOf(html, 'w'), />Resume</)
  assert.match(rowOf(html, 'w'), />Cancel</)
  assert.match(rowOf(html, 'r'), />Pause<\/button><button>Cancel</)
})

test('a job is named as in the picker, its date beside it; the rank column only while jobs wait', () => {
  const html = queue([job('20261203T000705-STL_Fox_base', { status: 'done' })])
  assert.match(html, /<table class="no-rank">/)
  assert.match(html, /<button class="link" title="20261203T000705-STL_Fox_base">STL Fox base<\/button><small> 2026-12-03 00:07<\/small>/)
  assert.doesNotMatch(queue([job('a', { position: 0 })]), /no-rank|<small> \d{4}-/)
})
