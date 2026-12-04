// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Feed.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { render, text } from './testRender.ts'

process.env.TZ = 'UTC'
const { Feed } = await import('./Feed.tsx')

const ev = (seq: number, type: string, data: unknown) => ({ seq, ts: new Date(Date.UTC(2026, 0, 1, 10, 0, seq)).toISOString(), type, data }) as JournalEvent
const feed = (events: JournalEvent[]) => render(h(Feed, { events, onSnap: () => {} }))
const lines = (html: string) => [...html.matchAll(/<li class="(feed-[a-z]+)">([\s\S]*?)<\/li>(?=<li class="feed-|<\/ol>)/g)].map((m) => [m[1], text(m[2])])

test('an empty journal shows the five filters, all on, and no lines', () => {
  const html = feed([])
  for (const k of ['Agent', 'Tools', 'Snapshots', 'Errors', 'System']) assert.match(html, new RegExp(`aria-pressed="true">${k}</button>`))
  assert.match(html, /role="group" aria-label="Filter the activity"/)
  assert.match(html, /<ol class="feed"><\/ol>/)
})

test('events read as one line each, newest first, tool runs folded, the agent’s markdown read without its marks', () => {
  const html = feed([
    ev(1, 'job.created', { jobId: 'j', scan: 's.stl', units: 'mm' }),
    ev(2, 'stage.started', { stage: 'build' }),
    ev(3, 'agent.message', { text: '# Plan\nThe **base** is a `box`.' }),
    ev(4, 'tool.called', { id: 1, tool: 'reverse_feature_add', args: {}, by: 'agent' }),
    ev(5, 'tool.result', { id: 1, tool: 'reverse_feature_add', ok: true, ms: 3, text: '', truncated: false, images: 0 }),
    ev(6, 'tool.called', { id: 2, tool: 'reverse_build', args: {}, by: 'agent' }),
    ev(7, 'tool.called', { id: 3, tool: 'reverse_feature_add', args: {}, by: 'agent' }),
    ev(8, 'tool.result', { id: 3, tool: 'reverse_feature_add', ok: false, ms: 3, text: 'x'.repeat(500), truncated: false, images: 0 }),
    ev(9, 'snapshot.created', { n: 2, afterTool: 'checkpoint', dir: '', model: null, project: null, features: [], metrics: { withinPct: 87.54, tolerance: 0.1 }, scanPose: null }),
    ev(10, 'snapshot.created', { n: 3, afterTool: 'x', dir: '', model: null, project: null, features: [], metrics: null, scanPose: null }),
    ev(11, 'job.failed', { error: 'credit exhausted', durationMs: 1 }),
    ev(12, 'job.failed', { error: 'some new reason', durationMs: 1 }),
    ev(13, 'usage.recorded', { usage: { input_tokens: 1, output_tokens: 1 }, turn: 1 }),
    ev(14, 'stage.finished', { stage: 'build', ok: true }),
  ])
  assert.deepEqual(lines(html), [
    ['feed-err', '10:00:12Job failed — some new reason'],
    ['feed-err', '10:00:11Job failed — API credit exhausted'],
    ['feed-snap', '10:00:10Snapshot 3'],
    ['feed-snap', '10:00:09Snapshot 2 · 87.5% within ±0.10 mm'],
    ['feed-err', `10:00:08reverse_feature_add refused — ${'x'.repeat(240)}`],
    ['feed-tool', '10:00:04▸ 3 tool calls reverse_feature_add, reverse_build'],
    ['feed-agent', '10:00:03Plan\nThe base is a box.'],
    ['feed-stage', '10:00:02Stage: Build'],
    ['feed-sys', '10:00:01Job created'],
  ])
  // A snapshot line is a button that shows it; a folded run opens on a click.
  assert.match(html, /<button class="link feed-snap-link" title="Show this snapshot">Snapshot 2/)
  assert.match(html, /<button class="fold" aria-expanded="false">/)
})

test('a long journal keeps the newest 400 lines', () => {
  const events = Array.from({ length: 1000 }, (_, i) => ev(i, 'agent.message', { text: `m${i}` }))
  const html = feed(events)
  assert.equal(html.match(/<li class="feed-agent">/g)?.length, 400)
  assert.match(html, /<li class="feed-agent"><time>[^<]+<\/time><div class="md">m999<\/div>/)
  assert.doesNotMatch(html, /<span>m599<\/span>/)
})

test('the agent ending, cleanly or not, and the other system lines', () => {
  const html = feed([
    ev(1, 'job.recovered', { fromSnapshot: null, project: null }),
    ev(2, 'job.recovered', { fromSnapshot: 4, project: 'p' }),
    ev(3, 'agent.ended', { ok: true, exitCode: 0, timedOut: false, summary: 'ignored', turns: 12 }),
    ev(4, 'agent.ended', { ok: false, exitCode: 1, timedOut: false, summary: '**boom**', turns: 3 }),
    ev(5, 'job.finished', { status: 'needs_review', step: '', project: '', durationMs: 1 }),
    ev(6, 'budget.exceeded', { what: 'wall_clock', used: 61, limit: 60 }),
    ev(7, 'validation.result', { met: false, phase: 'final', metrics: {}, failed: [], profile: 'p', criteria: {}, iteration: 0 }),
  ])
  const all = lines(html).map((l) => l[1].slice(8))
  assert.deepEqual(all, [
    'Criteria not met (final validation)',
    'Budget exceeded: run time (min) 61 / 60',
    'Job needs review',
    'Agent ended (3 turns) — boom',
    'Agent ended (12 turns)',
    'Recovered from snapshot 4',
    'Recovered from the scan',
  ])
})

test('newest first by time, even when an older event arrives last', () => {
  const late = { ...ev(3, 'job.paused', {}), ts: new Date(Date.UTC(2026, 0, 1, 9, 0, 0)).toISOString() } as JournalEvent
  const html = feed([ev(1, 'job.paused', {}), ev(2, 'stage.started', { stage: 'build' }), late])
  assert.deepEqual(
    lines(html).map((l) => l[1].slice(0, 8)),
    ['10:00:02', '10:00:01', '09:00:00'],
  )
})

test('the agent’s words keep their bullet lists, bold, code and headings', () => {
  const html = feed([ev(1, 'agent.message', { text: '# Done\nThe **base** is a `box`.\n\n- one\n- two **kept**\n\nAfter 2 * 3 - 1.' })])
  assert.match(html, /<div class="md"><b>Done<\/b>\nThe <b>base<\/b> is a <code>box<\/code>\.<ul><li>one<\/li><li>two <b>kept<\/b><\/li><\/ul>After 2 \* 3 - 1\.<\/div>/)
})
