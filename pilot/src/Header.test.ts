// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Header.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { emptyJobState, type JobState } from '../../shared/src/jobState.ts'
import { updateBilling } from './server.ts'
import { render, text } from './testRender.ts'
import { usageOf } from './util.ts'

const Header = await import('./Header.tsx')
const { HOLD_MS } = await import('./HoldButton.tsx')
const { Elapsed, RunUsage, AgentPicker, Controls, Review, Rescue, DeleteJob } = Header

const state = (o: Partial<JobState> = {}): JobState => ({ ...emptyJobState(), jobId: 'j1', ...o })
let seq = 0
const use = (events: JournalEvent[]) => usageOf(events, { currency: 'USD', models: {} })
const usage = (input: number, output: number, o: Record<string, unknown> = {}) =>
  ({ seq: seq++, ts: '2026-01-01T10:00:00Z', type: 'usage.recorded', data: { usage: { input_tokens: input, output_tokens: output }, turn: 1, ...o } }) as JournalEvent

test('the run time: nothing before a run, ticking while it runs, fixed once it ended', () => {
  const now = Date.parse('2026-01-01T10:01:15Z')
  assert.equal(render(h(Elapsed, { state: state(), now })), '')
  assert.equal(render(h(Elapsed, { state: state({ runStarted: '2026-01-01T10:00:00Z' }), now })), '<span class="elapsed" title="Run time">⏱ 1:15</span>')
  assert.equal(text(render(h(Elapsed, { state: state({ runStarted: '2026-01-01T10:00:00Z', runEnded: '2026-01-01T12:00:09Z' }), now }))), '⏱ 2:00:09')
  // A clock a little behind the server's start reads zero, not a negative time.
  assert.equal(text(render(h(Elapsed, { state: state({ runStarted: '2026-01-01T10:01:20Z' }), now }))), '⏱ 0:00')
})

test('the run usage: the cost when the CLI gave it, tokens and turns in its hint; else tokens and turns', () => {
  assert.equal(render(h(RunUsage, { usage: use([]) })), '')
  const html = render(h(RunUsage, { usage: use([usage(1000, 500, { usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000 }, total: true, turn: 5, costUsd: 0.123 })]) }))
  assert.match(html, /^<span class="run-usage" title="3\.5 k tokens · 5 turns\nTokens and agent turns of this job">/)
  assert.equal(text(html), '$0.12')
  // No price known: no cost.
  assert.equal(text(render(h(RunUsage, { usage: use([usage(400, 100)]) }))), '500 tokens · 1 turns')
})

test('the job’s agent chip: the model and who pays, the switch shown while it runs', () => {
  const chip = (s: JobState, events: JournalEvent[] = []) => text(render(h(AgentPicker, { jobId: 'j1', state: s, events })))
  assert.equal(chip(state()), 'This job · Default · Claude subscription')
  assert.equal(chip(state({ status: 'done', agentModel: 'claude-x', agentAuth: 'api_key' })), 'This job · claude-x · API credits')
  // Running, the chip names what the run uses: the run's model, else the last model the usage names (never "<synthetic>").
  const used = [usage(1, 1, { model: 'claude-used' }), usage(1, 1, { model: '<synthetic>' })]
  assert.equal(chip(state({ status: 'running' }), used), 'This job · claude-used · Claude subscription→ Default · Claude subscription')
  const html = render(h(AgentPicker, { jobId: 'j1', state: state({ status: 'running', runModel: 'a', agentModel: 'b', runAuth: 'subscription', agentAuth: 'api_key' }), events: [] }))
  assert.match(html, /class="chip-btn auth-subscription switching" aria-expanded="false" title="The AI model working on this job/)
  assert.equal(text(html), 'This job · a · Claude subscription→ b · API credits')
  assert.equal(chip(state({ status: 'paused', runModel: 'a', agentModel: 'a', runAuth: 'subscription' })), 'This job · a · Claude subscription')
})

test('the controls show only while the job runs and until the part is accepted', () => {
  const controls = (o: Partial<JobState>) => render(h(Controls, { jobId: 'j1', state: state(o) }))
  for (const status of ['queued', 'done', 'needs_review', 'failed'] as const) assert.equal(controls({ status }), '', status)
  const running = controls({ status: 'running' })
  assert.match(running, /<button class="icon-btn" title="The agent halts at its next tool call[^"]*" aria-label="Pause"><svg[^]*?<\/button><button class="hold icon-btn danger" style="--hold:1000ms" title="The agent halts at its next tool call[^"]* — hold for a second" aria-label="Stop"><svg[^]*?<\/button><span class="vr"><\/span><button class="hold good big" style="--hold:1000ms" title="The model is good as it stands[^"]* — hold for a second"><svg[^>]*><path d="[^"]*"><\/path><\/svg>Good part<\/button>/)
  // The restart rides with the run buttons, before the good part that ends the header.
  assert.match(render(h(Controls, { jobId: 'j1', state: state({ status: 'running' }) }, h('i', { id: 'restart' }))), /aria-label="Stop">[^]*?<\/button><i id="restart"><\/i><span class="vr">/)
  assert.equal(text(controls({ status: 'paused' })), 'Good part')
  assert.match(controls({ status: 'paused' }), /aria-label="Resume"[^]*aria-label="Stop"/)
  // Once a stop is asked for, only the acceptance is left, and the window says the run is ending.
  assert.equal(text(controls({ status: 'running', stopRequested: true })), 'Stopping: the agent ends at its next step, then the model is exported for reviewGood part')
  // Accepted: no button left, but the run is still exporting.
  assert.equal(text(controls({ status: 'running', stopRequested: true, accepted: true })), 'Validated as is: exporting the model')
  // A resume that waits for a slot: no second Resume button, the wait said instead.
  assert.equal(text(controls({ status: 'paused', resumeWaiting: true })), 'Resuming as soon as a slot is free…Good part')
  assert.doesNotMatch(controls({ status: 'paused', resumeWaiting: true }), /aria-label="Resume"/)
})

test('the review offers good and bad, bad saying whether it holds the job or finishes the open notes', () => {
  const html = render(h(Review, { jobId: 'j1', openNotes: 0, onHold: () => {} }))
  assert.match(html, /<button class="danger big pair" title="Put the job on hold[^"]*"><svg[^>]*><path d="[^"]*"><\/path><\/svg>Bad<\/button><button class="good big pair" title="The result is right: mark the job done"><svg[^>]*><path d="[^"]*"><\/path><\/svg>Good<\/button>/)
  assert.match(render(h(Review, { jobId: 'j1', openNotes: 2, onHold: () => {} })), /<button class="danger big pair" title="Send it back to the agent to finish the notes still open"><svg[^>]*><path d="[^"]*"><\/path><\/svg>Bad<\/button>/)
})

test('who pays by default follows the billing the server sent', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ defaultAuth: 'api_key', chosen: 'api_key', apiKey: true, credits: null }))) as typeof fetch
  assert.equal(await updateBilling({}), null)
  assert.equal(text(render(h(AgentPicker, { jobId: 'j1', state: state(), events: [] }))), 'This job · Default · API credits')
})

test('a failed job offers its snapshot on show as the good part, when it can be one', () => {
  const rescue = (o: { usable?: boolean; serving?: boolean } = {}) =>
    render(h(Rescue, { n: 95, usable: o.usable ?? true, later: 0, serving: o.serving ?? true, onChoose: async () => null }))
  assert.match(rescue(), /<button class="hold good big" style="--hold:1000ms" title="The model of snapshot 95 is right[^"]*Snapshot 95 becomes the job&#x27;s result[^"]* — hold for a second"><svg[^>]*><path d="[^"]*"><\/path><\/svg>Good part<\/button>/)
  // No STEP saved with it, or no queue to write the choice: said, and the button is off.
  assert.match(rescue({ usable: false }), /<button class="hold good big" style="--hold:1000ms" disabled="" title="No STEP was saved with this snapshot[^"]*">/)
  assert.match(rescue({ serving: false }), /<button class="hold good big" style="--hold:1000ms" disabled="" title="Choosing a final part needs the queue[^"]*">/)
})

test('the agent fields: the default model named, API credits offered only with a key', () => {
  const { AgentFields } = Header
  const agent = { models: [{ id: 'claude-a', label: 'A' }], defaultModel: 'claude-a', defaultAuth: 'subscription' as const, apiKey: false, onCreditExhausted: 'pause_queue' as const }
  const html = render(h(AgentFields, { agent, model: '', setModel: () => {}, auth: '', setAuth: () => {}, disabled: false }))
  assert.match(html, /<option value="" selected="">Default \(A\)<\/option><option value="claude-a">A<\/option>/)
  assert.match(html, /<option value="api_key" disabled="">/)
  assert.doesNotMatch(render(h(AgentFields, { agent: { ...agent, apiKey: true }, model: '', setModel: () => {}, auth: '', setAuth: () => {}, disabled: false })), /value="api_key" disabled/)
})

test('deleting a job from the menu is held for a second, and needs the queue', () => {
  assert.equal(HOLD_MS, 1000)
  assert.match(render(h(DeleteJob, { jobId: 'j1', serving: true })), /<button class="hold menu-item danger" style="--hold:1000ms" title="Deletes the job[^"]* — hold for a second">[^]*Hold to delete this job<\/button>/)
  assert.match(render(h(DeleteJob, { jobId: 'j1', serving: false })), /<button class="hold menu-item danger" style="--hold:1000ms" disabled="" title="Deleting a job needs the queue[^"]*">/)
})
