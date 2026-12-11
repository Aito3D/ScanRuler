// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendMetrics, readMetrics, runMetrics } from '../src/metrics.ts'
import type { JournalEvent } from '../src/journal.ts'

test('a run is summed from its own events only: success, turns, tokens, cost, acceptance', () => {
  let seq = 0
  const ev = (type: string, data: unknown) => ({ seq: ++seq, ts: 't', type, data }) as JournalEvent
  const events = [
    ev('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' }),
    ev('job.started', { mode: 'fresh', attempt: 1 }),
    ev('usage.recorded', { usage: { input_tokens: 999, output_tokens: 999 }, model: 'old', turn: 1 }),
    ev('job.finished', { status: 'needs_review', step: '/a', project: '/b', durationMs: 1 }),
    // The run being measured starts here.
    ev('job.queued', { reason: 'notes', mode: 'correction' }),
    ev('job.started', { mode: 'correction', attempt: 2 }),
    ev('usage.recorded', { usage: { input_tokens: 0, output_tokens: 0 }, model: 'p', turn: 0 }),
    ev('usage.recorded', { usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }, model: 'm', turn: 1 }),
    ev('usage.recorded', { usage: { input_tokens: 1, output_tokens: 2 }, model: 'm', turn: 2 }),
    ev('agent.ended', { ok: true, exitCode: 0, timedOut: false, summary: '', turns: 2 }),
    ev('usage.recorded', { usage: { input_tokens: 11, output_tokens: 7 }, model: 'm', turn: 2, total: true, costUsd: 0.25 }),
    ev('validation.result', { metrics: { withinPct: 97.5 }, met: true, failed: [], profile: 'usine', criteria: {}, phase: 'final', iteration: 1 }),
    ev('job.finished', { status: 'done', step: '/a', project: '/b', durationMs: 1 }),
  ]
  const accepted = [...events.slice(0, -2), ev('validation.result', { metrics: { withinPct: 60 }, met: false, failed: [], profile: 'usine', criteria: {}, phase: 'final', iteration: 0 }), ev('job.finished', { status: 'done', step: '/a', project: '/b', durationMs: 1, criteriaMet: false }), ev('job.approved', {})]
  const m = runMetrics(events, 4, { jobId: 'j', scan: '/s.stl', agent: 'claude', profile: 'usine', status: 'done', durationMs: 60_000, appVersion: '0.11.3' })
  assert.equal(m.attempt, 2)
  assert.equal(m.mode, 'correction')
  assert.equal(m.turns, 2, 'the planner call (turn 0) is not an agent turn')
  assert.deepEqual(m.tokens, { input: 11, output: 7, cacheRead: 100, cacheCreation: 20 })
  assert.equal(m.costUsd, 0.25)
  assert.equal(m.model, 'm', 'the model that built it, not the planner’s')
  assert.equal(m.criteriaMet, true)
  assert.equal(m.accepted, false)
  const a = runMetrics(accepted, 4, { jobId: 'j', scan: '/s.stl', agent: 'claude', profile: 'usine', status: 'done', durationMs: 1, appVersion: null })
  assert.deepEqual([a.status, a.criteriaMet, a.accepted], ['done', false, true], 'done by the person, not by the criteria')
  assert.equal(m.withinPct, 97.5)
  assert.deepEqual([m.roughModelMs, m.readsBeforeRough], [null, null], 'no scan built from here')
  const root = mkdtempSync(join(tmpdir(), 'eitri-metrics-'))
  appendMetrics(root, m)
  appendMetrics(root, { ...m, jobId: 'k' })
  assert.deepEqual(readMetrics(root).map((x) => x.jobId), ['j', 'k'])
})

test('a fresh run says when its model first got close, and how many readings the agent took before', () => {
  let seq = 0
  const at = (min: number, type: string, data: unknown) => ({ seq: ++seq, ts: new Date(Date.UTC(2026, 0, 1) + min * 60_000).toISOString(), type, data }) as JournalEvent
  const call = (min: number, tool: string, by = 'agent', args: unknown = {}) => at(min, 'tool.called', { id: seq, tool, args, by })
  const check = (min: number, withinPct?: number) => at(min, 'validation.result', { metrics: { withinPct }, met: false, failed: [], profile: 'fonderie', criteria: {}, phase: 'checkpoint', iteration: 0 })
  const run = (mode: string, ...rest: JournalEvent[]) => [at(0, 'job.started', { mode, attempt: 1 }), ...rest]
  const o = { jobId: 'j', scan: '/s.stl', agent: 'claude', profile: 'fonderie', status: 'done', durationMs: 1, appVersion: null, minWithinPct: 80 }
  const read = (events: JournalEvent[], minWithinPct: number | undefined = 80) => {
    const m = runMetrics(events, 0, { ...o, minWithinPct })
    return [m.roughModelMs, m.readsBeforeRough]
  }
  const built = () => [
    // A snapshot's share is upstream's quick compare, on another scale (55 % where the check read 84.5 %): not read.
    at(1, 'snapshot.created', { n: 1, metrics: { withinPct: 95 } }),
    call(2, 'section_cut', 'orchestrator'),
    call(3, 'reverse_section_fit'),
    call(4, 'scanruler_batch', 'agent', { calls: [{ tool: 'element_fit' }, { tool: 'scan_draft' }, { tool: 'reverse_feature_add' }] }),
    check(5, 28.9),
    call(6, 'reverse_feature_add'),
    check(11, 71),
    call(12, 'reverse_section_fit'),
    check(15, 85),
  ]
  assert.deepEqual(read(run('fresh', ...built())), [11 * 60_000, 3])
  assert.deepEqual(read(run('fresh', check(4), check(5, 69.9))), [null, null], 'never within 10 points of the limit')
  assert.deepEqual(read(run('correction', ...built())), [null, null], 'the model was there already')
  const timeless = run('fresh', check(5, 90)).map((e) => ({ ...e, ts: 't' })) as JournalEvent[]
  assert.equal(read(timeless)[0], null, 'an unreadable time is no time')
})
