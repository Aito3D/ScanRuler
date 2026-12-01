// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Timeline.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { render, text } from './testRender.ts'

process.env.TZ = 'UTC'
const { Timeline } = await import('./Timeline.tsx')

type Snap = JournalEvent<'snapshot.created'>
const snap = (seq: number, n: number, withinPct: number | undefined, afterTool = 'reverse_feature_add', features: string[] = [], o: Partial<Snap['data']> = {}) =>
  ({ seq, ts: new Date(Date.UTC(2026, 0, 1, 10, 0, n)).toISOString(), type: 'snapshot.created', data: { n, afterTool, dir: '', model: null, project: null, features: features.map((name) => ({ name })), metrics: withinPct === undefined ? null : { withinPct, tolerance: 0.1 }, scanPose: null, ...o } }) as Snap
const ev = (seq: number, type: string, data: unknown) => ({ seq, ts: '2026-01-01T10:00:00Z', type, data }) as JournalEvent
const timeline = (o: Partial<Parameters<typeof Timeline>[0]> & { snaps: Snap[] }) =>
  render(h(Timeline, { events: [], live: true, onPick: () => {}, target: null, ...o }))
const label = (html: string) => text(html.match(/<span class="tl-label">([\s\S]*?<\/small>)<\/span>/)![1])

const snaps = [
  snap(2, 1, 60, 'checkpoint 1', ['base']),
  snap(5, 2, 85, 'reverse_feature_add', ['base', 'hole']),
  snap(9, 3, 90, 'checkpoint 2', ['base', 'boss', 'rib', 'slot', 'fillet']),
]

test('no snapshots: one line saying so', () => {
  assert.equal(timeline({ snaps: [] }), '<div class="timeline muted">No snapshots yet.</div>')
})

test('following live: the newest snapshot, its gain, what it added and lost, and the live chip', () => {
  const html = timeline({ snaps })
  assert.equal(label(html), 'Snapshot 3 / 3 · 90.0% ▲ 5.0after checkpoint 2 · 10:00:03 · + boss, rib, slot +1 · − hole')
  assert.match(html, /<span class="up" title="boss, rib, slot, fillet">/)
  assert.match(html, /role="img" aria-label="Share of the scan within tolerance, snapshot by snapshot"/)
  assert.match(html, /<input type="range" class="tl-range" min="1" max="3" step="1" aria-label="Timeline" value="3"\/>/)
  assert.match(html, /<button title="First snapshot" aria-label="First snapshot">⏮<\/button>/)
  assert.match(html, /<button title="Previous snapshot \(←\)" aria-label="Previous snapshot \(←\)">/)
  assert.match(html, /<button disabled="" title="Next snapshot \(→\)" aria-label="Next snapshot \(→\)">/)
  assert.match(html, /<span class="chip chip-running live-chip"><span class="pulse" aria-hidden="true"><\/span>Live<\/span>/)
  assert.doesNotMatch(html, /Follow live/)
  // Checkpoints are dots on the curve.
  assert.equal(html.match(/class="tl-check"/g)?.length, 2)
})

test('looking at the first snapshot, not live: back buttons off, a follow-live button', () => {
  const html = timeline({ snaps, current: snaps[0], live: false })
  assert.match(html, /<button disabled="" title="First snapshot"/)
  assert.match(html, /<button disabled="" title="Previous snapshot/)
  assert.match(html, /<button title="Next snapshot/)
  assert.match(html, /<button title="Follow live \(L\)">Follow live<\/button>/)
  assert.match(html, /value="1"\/>/)
  assert.equal(label(html), 'Snapshot 1 / 3 · 60.0%after checkpoint 1 · 10:00:01')
})

test('a change under 0.05 point is not shown; a fall is; a long tool name is cut', () => {
  const tool = 'x'.repeat(90)
  assert.equal(label(timeline({ snaps: [snap(1, 1, 80), snap(2, 2, 80.04, tool)] })), `Snapshot 2 / 2 · 80.0%after ${'x'.repeat(70)}… · 10:00:02`)
  assert.match(label(timeline({ snaps: [snap(1, 1, 80), snap(2, 2, 72.5)] })), /· 72\.5% ▼ 7\.5after/)
})

test('snapshots without readings draw no curve and show no share', () => {
  const html = timeline({ snaps: [snap(1, 1, undefined), snap(2, 2, undefined)] })
  assert.doesNotMatch(html, /tl-line|tl-area/)
  assert.equal(label(html), 'Snapshot 2 / 2after reverse_feature_add · 10:00:02')
  // One snapshot alone sits in the middle.
  assert.match(timeline({ snaps: [snap(1, 1, 50)] }), /<line class="tl-cur" x1="50" x2="50"/)
})

test('the target line, stage bands, refused calls, and the chosen snapshot', () => {
  const html = timeline({
    snaps,
    target: 95,
    chosen: 3,
    onChoose: async () => null,
    events: [ev(1, 'stage.started', { stage: 'build' }), ev(6, 'tool.result', { tool: 'x', ok: false }), ev(7, 'tool.result', { tool: 'y', ok: false }), ev(8, 'stage.started', { stage: 'validate' })],
  })
  assert.match(html, /<line class="tl-target"/)
  assert.match(html, /<rect x="0" width="100" y="31" height="3" fill="#d9a441" opacity="0.85"><title>Build<\/title><\/rect>/)
  assert.match(html, /<rect x="100" width="0.3" y="31" height="3" fill="#2fb36b" opacity="0.85"><title>Validate<\/title>/)
  // Two refused calls before the same snapshot are one tick.
  assert.equal(html.match(/class="tl-err"/g)?.length, 1)
  assert.match(html, /<line class="tl-chosen" x1="100" x2="100" y1="0" y2="31" vector-effect="non-scaling-stroke"><title>Snapshot 3: the final part, chosen by hand<\/title>/)
  assert.match(html, /<span class="chip chip-done tl-final">final part<\/span>/)
  assert.match(html, /<div class="tl-track" title="Right-click a snapshot to set it as the final part">/)
  // Without a way to choose, no hint on the track.
  assert.match(timeline({ snaps }), /<div class="tl-track">/)
})

test('a long history renders, the floor following the bulk of the readings', () => {
  const many = Array.from({ length: 500 }, (_, i) => snap(i, i + 1, i < 5 ? 2 : 80 + (i % 10)))
  const html = timeline({ snaps: many })
  assert.match(label(html), /^Snapshot 500 \/ 500 · 89\.0%/)
  // The first rough readings sit on the axis (y 30) instead of stretching the scale.
  assert.match(html, /<path class="tl-line" d="M0,30L/)
})

test('a part started again from the scan is marked where its new run begins', () => {
  const started = (seq: number, attempt: number, mode = 'fresh') => ev(seq, 'job.started', { mode, attempt })
  const html = timeline({ snaps, events: [started(1, 1), started(4, 2, 'correction'), started(6, 3)] })
  assert.equal(html.match(/class="tl-run"/g)?.length, 1, 'the first run and a correction pass are not marked')
  assert.match(html, /<title>Run 3 starts here: the part modelled again from the scan<\/title>/)
  assert.doesNotMatch(timeline({ snaps, events: [started(1, 1)] }), /tl-run/)
})
