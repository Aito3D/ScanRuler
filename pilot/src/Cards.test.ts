// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Cards.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { emptyJobState, type JobState } from '../../shared/src/jobState.ts'
import { render, text } from './testRender.ts'
import { usageOf, type Snap } from './util.ts'

const { BriefCard, VerdictCard, CriteriaCard, HotspotsCard, FeaturesCard, UsageCard, Questions } = await import('./Cards.tsx')

const state = (o: Partial<JobState> = {}): JobState => ({ ...emptyJobState(), jobId: 'j1', ...o })
let seq = 0
const use = (events: JournalEvent[]) => usageOf(events, { currency: 'USD', models: {} })
const ev = (type: string, data: unknown) => ({ seq: seq++, ts: '2026-01-01T10:00:00Z', type, data }) as JournalEvent
const snap = (n: number, metrics: Snap['data']['metrics']) => ev('snapshot.created', { n, afterTool: 't', dir: '', model: null, project: null, features: [], metrics, scanPose: null }) as Snap
const validation = (o: Record<string, unknown> = {}) =>
  ({ metrics: { withinPct: 91.25, p99: 0.31, worstPlace: 0.4, volumeErrorPct: 1.234 }, met: false, failed: [{ criterion: 'deviation', value: 0.31, limit: 0.3 }], profile: 'p', criteria: { tolerance: 0.1, minWithinPct: 95, maxDeviation: 0.3, maxVolumeErrorPct: 2 }, phase: 'final', iteration: 2, ...o }) as JobState['lastValidation']

test('the brief: none, one, and the note while the agent runs; no edit without the queue', () => {
  assert.match(text(render(h(BriefCard, { jobId: 'j1', state: state() }))), /No brief: the agent works from the scan alone\./)
  const html = render(h(BriefCard, { jobId: 'j1', state: state({ status: 'running', brief: 'A bracket, <worn> on one side' }) }))
  assert.match(html, /<p class="brief-text">A bracket, &lt;worn&gt; on one side<\/p>/)
  assert.match(html, /The agent has this brief\. To add something now, leave a note\./)
  assert.doesNotMatch(html, /<button/)
})

test('the verdict with no snapshot at all shows dashes, an empty gauge', () => {
  const html = render(h(VerdictCard, { snaps: [], index: 0, state: state() }))
  assert.match(html, /^<div class="card verdict verdict-">/)
  assert.match(html, /<b class="verdict-pct">—<\/b>/)
  assert.match(html, /within ±— mm/)
  assert.match(html, /role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="Fit"/)
  assert.doesNotMatch(html, /gauge-target|gauge-best|target \d|best \d/)
  assert.equal(html.match(/<b>—<\/b>/g)?.length, 3)
})

test('the verdict: the share, its change, the target and the best so far', () => {
  const snaps = [snap(1, { withinPct: 80 }), snap(2, null), snap(3, { withinPct: 92, tolerance: 0.1, rms: 0.04567, p95: 0.12, bodies: 1 }), snap(4, { withinPct: 85 })]
  const html = render(h(VerdictCard, { snaps, index: 2, state: state({ lastValidation: validation() }) }))
  assert.match(html, /^<div class="card verdict verdict-near">/)
  assert.match(html, /<small class="muted">snapshot 3 · quick compare<\/small>/)
  assert.match(html, /<b class="verdict-pct">92\.0%<\/b>/)
  // The change is against the nearest earlier snapshot with a reading.
  assert.match(html, /<span class="up" title="Since the previous snapshot">▲ 12\.0 pt<\/span>/)
  assert.match(html, /aria-valuenow="92"/)
  assert.match(html, /<div class="gauge-target" style="left:95%" title="target 95%"><\/div>/)
  assert.doesNotMatch(html, /gauge-best/)
  assert.match(text(html), /0\.046RMS \(mm\)0\.120p95 \(mm\)1bodies/)
  // An older snapshot shows the best mark at the better one; its fall is shown down.
  const later = render(h(VerdictCard, { snaps, index: 3, state: state() }))
  assert.match(later, /^<div class="card verdict verdict-neutral">/)
  assert.match(later, /<span class="down arrived" title="Since the previous snapshot">▼ 7\.0 pt<\/span>/)
  assert.match(later, /<div class="gauge-best" style="left:92%" title="best 92\.0%"><\/div>/)
  assert.match(render(h(VerdictCard, { snaps, index: 0, state: state({ lastValidation: validation() }) })), /verdict-far/)
  assert.match(render(h(VerdictCard, { snaps: [snap(1, { withinPct: 99 })], index: 0, state: state({ status: 'running', lastValidation: validation() }) })), /verdict-good/)
})

test('the verdict of a job that ended: the final validation in the headline, the quick compare beside it', () => {
  const snaps = [snap(1, { withinPct: 80 }), snap(2, { withinPct: 99, tolerance: 0.2 })]
  const ended = state({ status: 'needs_review', lastValidation: validation() })
  const html = render(h(VerdictCard, { snaps, index: 1, state: ended }))
  assert.match(html, /^<div class="card verdict verdict-near">/)
  assert.match(html, /<small class="muted">final validation · full review<\/small>/)
  assert.match(html, /<b class="verdict-pct">91\.3%<\/b>/)
  assert.match(text(html), /within ±0\.10 mmsnapshot 2 quick compare 99\.0%/)
  assert.doesNotMatch(html, /Since the previous snapshot|gauge-best|best \d/)
  // Scrubbed back, a checkpoint validation, or a final part set by hand: the snapshot's own reading.
  assert.match(render(h(VerdictCard, { snaps, index: 0, state: ended })), /<b class="verdict-pct">80\.0%<\/b>/)
  assert.match(render(h(VerdictCard, { snaps, index: 1, state: state({ status: 'done', lastValidation: validation({ phase: 'checkpoint' }) }) })), /<b class="verdict-pct crossed">99\.0%<\/b>/)
  assert.match(render(h(VerdictCard, { snaps, index: 1, state: state({ status: 'done', chosenSnapshot: 2, lastValidation: validation() }) })), /<b class="verdict-pct crossed">99\.0%<\/b>/)
})

test('the criteria: pending, then each row against its limit', () => {
  assert.match(render(h(CriteriaCard, { state: state() })), /<p class="muted">Not judged yet\.<\/p>/)
  const html = render(h(CriteriaCard, { state: state({ lastValidation: validation() }) }))
  assert.match(html, /<span class="chip chip-warn">not met<\/span>/)
  assert.match(html, /Full body review · final validation · pass 2/)
  const rows = [...html.matchAll(/<tr class="(\w+)">([\s\S]*?)<\/tr>/g)].map((m) => `${m[1]}: ${[...m[2].matchAll(/<td>(.*?)<\/td>/g)].map((c) => c[1]).join(' | ')}`)
  assert.deepEqual(rows, [
    'good: Within ±0.10 mm | ≥ 95% | 91.3% | ✓',
    'bad: p99 deviation (mm) | ≤ 0.3 | 0.310 | ✗',
    'good: Deepest place off (mm) | ≤ 0.3 | 0.400 | ✓',
    'good: Volume error | ≤ 2% | 1.23% | ✓',
  ])
  const met = render(h(CriteriaCard, { state: state({ lastValidation: validation({ met: true, failed: [], iteration: 0, phase: 'checkpoint', metrics: {} }) }) }))
  assert.match(met, /<span class="chip chip-done">met<\/span>/)
  assert.match(met, /Full body review · at the last checkpoint<\/p>/)
  assert.match(met, /<td>—<\/td>/)
  // Once the STEP is exported and read back, its two rows join.
  const step = render(h(CriteriaCard, { state: state({ lastValidation: validation({ metrics: { stepOk: true, stepParts: 2 }, failed: [{ criterion: 'parts', value: 2, limit: 1 }] }) }) }))
  assert.match(step, /<tr class="good"><td>STEP reads back valid<\/td><td>✓<\/td><td>✓<\/td><td>✓<\/td><\/tr>/)
  assert.match(step, /<tr class="bad"><td>Solids in the STEP<\/td><td>1<\/td><td>2<\/td><td>✗<\/td><\/tr>/)
})

test('the hotspots: none without a map, then each place with go and note buttons', () => {
  const noop = () => {}
  assert.equal(render(h(HotspotsCard, { stats: null, onGo: noop, onNote: noop })), '')
  const hist = { bins: [], range: 1, total: 1000, within: 875 }
  assert.match(text(render(h(HotspotsCard, { stats: { hist, hotspots: [], tolerance: 0.1 }, onGo: noop, onNote: noop }))), /12\.5% out of tolerance \(map\)Nothing out of tolerance\./)
  const html = render(h(HotspotsCard, { stats: { hist, tolerance: 0.1, hotspots: [{ point: [0, 0, 0], d: 0.25, count: 12 }, { point: [1, 1, 1], d: -0.1, count: 3 }] }, onGo: noop, onNote: noop }))
  const items = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => text(m[1]))
  assert.deepEqual(items, ['+0.250excess material · 12 pts', '−0.100missing material · 3 pts'])
  assert.match(html, /<span class="hot-d pos">/)
  assert.match(html, /<span class="hot-d neg">/)
  assert.equal(html.match(/aria-label="Go there"/g)?.length, 2)
  assert.equal(html.match(/aria-label="Leave a note here"/g)?.length, 2)
  // A map with no readings says nothing about the share out of tolerance.
  const empty = text(render(h(HotspotsCard, { stats: { hist: { bins: [], range: 1, total: 0, within: 0 }, hotspots: [], tolerance: 0.1 }, onGo: noop, onNote: noop })))
  assert.doesNotMatch(empty, /out of tolerance \(map\)/)
  assert.match(empty, /Nothing out of tolerance\./)
})

test('the features: nothing without a list; sketches hidden, failures counted, corrections and fit shown', () => {
  for (const features of [undefined, null, {}, []]) assert.equal(render(h(FeaturesCard, { features, events: [], fit: null, target: null })), '')
  const features = [
    { name: 'sk', kind: 'sketch', status: 'ok' },
    { name: 'base', kind: 'extrude', status: 'ok' },
    { name: 'hole', kind: 'hole', status: 'error' },
    { kind: 'fillet' },
  ]
  const events = [ev('correction.tried', { feature: 'base', kept: false }), ev('correction.tried', { feature: 'base', kept: true }), ev('correction.tried', { feature: 'hole', kept: false })]
  const html = render(h(FeaturesCard, { features, events, fit: [{ name: 'base', withinPct: 97.4 }, { name: 'hole', withinPct: 70 }], target: 90 }))
  assert.match(html, /<h2>Features <small class="muted">4<\/small><\/h2><span class="chip chip-failed">1 failing<\/span>/)
  assert.match(html, /<button class="link" title="Fit per feature, at the last full review">sort by fit<\/button><button class="link">show all<\/button>/)
  const items = [...html.matchAll(/<li class="(\w*)">([\s\S]*?)<\/li>/g)].map((m) => `${m[1]}: ${text(m[2])}`)
  assert.deepEqual(items, [': baseextrudecorrected97%', 'bad: holeholetry undone70%', ': fillet'])
  assert.match(html, /<span class="fit fit-good" title="Fit per feature, at the last full review"><span class="fit-bar"><span style="width:97.4%">/)
  assert.match(html, /<span class="fit fit-far"/)
  // No per-feature fit: no sort button.
  assert.doesNotMatch(render(h(FeaturesCard, { features, events: [], fit: null, target: null })), /sort by fit/)
})

test('the usage: nothing before the first turn, then tokens, rate, cache share and cost', () => {
  assert.equal(render(h(UsageCard, { usage: use([]), state: state(), now: 0 })), '')
  const events = [ev('usage.recorded', { usage: { input_tokens: 10_000, output_tokens: 20_000, cache_read_input_tokens: 70_000 }, model: 'claude-x', turn: 12, total: true, costUsd: 1.5 })]
  const html = render(h(UsageCard, { usage: use(events), state: state({ runStarted: '2026-01-01T10:00:00Z', runEnded: '2026-01-01T10:10:00Z' }), now: 0 }))
  assert.match(html, /<h2>Usage<\/h2><small class="muted">claude-x<\/small>/)
  assert.match(text(html), /12turns100 ktokens10\.0 ktokens \/ min88%from cache/)
  assert.match(text(html), /in 80\.0 k · out 20\.0 k · cost \$1\.50/)
  assert.match(html, /<p class="billing auth-subscription"><b>Claude subscription<\/b>/)
  assert.match(text(html), /API-equivalent value: \$1\.50, not billed\./)
  // Unpriced and not timed: no rate, a hint to add the price; on API credits no "not billed".
  const unpriced = render(h(UsageCard, { usage: use([ev('usage.recorded', { usage: { input_tokens: 5, output_tokens: 5 }, turn: 1 })]), state: state({ runAuth: 'api_key' }), now: 0 }))
  assert.match(text(unpriced), /—tokens \/ min/)
  assert.match(unpriced, /Add the model’s price to orchestrator\/config\.local\.json/)
  assert.match(unpriced, /<p class="billing auth-api_key"><b>API credits<\/b>/)
  assert.doesNotMatch(unpriced, /not billed|class="cost"/)
})

test('open questions: only those not answered, each with its assumption', () => {
  assert.equal(render(h(Questions, { events: [] })), '')
  const html = render(h(Questions, {
    events: [
      ev('question.opened', { questionId: 'q1', question: 'Is the hole threaded?', assumption: 'plain' }),
      ev('question.opened', { questionId: 'q2', question: 'Draft angle?', assumption: '0°' }),
      ev('question.answered', { questionId: 'q1', answer: 'no' }),
    ],
  }))
  assert.match(html, /<h2>Open questions <small class="muted">1<\/small><\/h2>/)
  assert.equal(text(html.match(/<ul class="questions">([\s\S]*)<\/ul>/)![1]), 'Draft angle?assumed: 0°')
  assert.equal(render(h(Questions, { events: [ev('question.opened', { questionId: 'q3', question: 'x', assumption: 'y' }), ev('question.answered', { questionId: 'q3', answer: 'z' })] })), '')
})
