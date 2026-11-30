// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/Notes.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { emptyJobState, type JobState, type NoteState } from '../../shared/src/jobState.ts'
import { render, text } from './testRender.ts'

process.env.TZ = 'UTC'
const { NotesPanel, QuickNote, EMPTY_DRAFT, clearForSend } = await import('./Notes.tsx')
type Draft = typeof EMPTY_DRAFT

const noop = () => {}
const state = (o: Partial<JobState> = {}): JobState => ({ ...emptyJobState(), jobId: 'j1', status: 'running', ...o })
const panel = (o: { state?: JobState; draft?: Partial<Draft>; picking?: boolean; hideDone?: boolean; features?: string[]; selected?: string | null } = {}) =>
  render(h(NotesPanel, { jobId: 'j1', state: o.state ?? state(), draft: { ...EMPTY_DRAFT, ...o.draft }, setDraft: noop, picking: o.picking ?? false, setPicking: noop, features: o.features ?? [], selected: o.selected ?? null, hideDone: o.hideDone ?? false, setHideDone: noop, onShow: noop }))
const note = (noteId: string, o: Partial<NoteState> = {}): NoteState => ({ noteId, text: `text ${noteId}`, priority: 'correction', anchor: { kind: 'part' }, ts: '2026-01-01T09:05:00Z', status: 'pending', ...o })
const pairs = (html: string) => [...html.matchAll(/<li id="note-[^"]+" class="([^"]+)">([\s\S]*?)<\/li>(?=<li id=|<\/ol>)/g)].map((m) => `${m[1]}: ${text(m[2])}`)

test('no notes: the invitation to talk to the agent, and a composer that waits for a place', () => {
  const html = panel()
  assert.match(html, /<li class="thread-empty"><b>Talk to the agent<\/b>/)
  assert.doesNotMatch(html, /notes-queue/)
  assert.match(html, /<option value="correction" selected="">Correction — read when the current feature is done<\/option>/)
  assert.match(html, /aria-label="When the agent reads it"/)
  assert.match(html, /<select aria-label="Anchor"><option value="region" selected="">A place on the scan<\/option>/)
  assert.match(html, /title="Each click on the scan adds a place to the note">[\s\S]*?Pick on the scan<\/button>/)
  assert.match(html, /<small class="muted spacer">Pick a place on the scan first<\/small><button class="primary" disabled="">Send note<\/button>/)
  assert.match(html, /<input type="number" min="0.5" max="100" step="0.5" value="3"\/>/)
})

test('the composer says when a note will reach the agent', () => {
  assert.match(panel({ state: state({ status: 'queued' }) }), /The job is waiting its turn/)
  // A note on a queued job waits in its inbox, which the journal does not show: it says so.
  assert.match(panel({ state: state({ status: 'queued', notes: [note('a')] }) }), /Waiting in the job’s inbox/)
  for (const status of ['done', 'needs_review', 'failed'] as const) assert.match(panel({ state: state({ status }) }), /The job has ended: a note starts a correction pass/, status)
  assert.doesNotMatch(panel(), /waiting its turn|has ended/)
})

test('a note can be sent once it has text and an anchor', () => {
  assert.match(panel({ draft: { text: 'x', anchorKind: 'part' } }), /↵ to send · ⇧↵ new line<\/small><button class="primary">Send note<\/button>/)
  assert.match(panel({ draft: { text: '   ', anchorKind: 'part' } }), /<button class="primary" disabled="">Send note/)
  // A feature note needs its feature.
  const feat = panel({ draft: { text: 'x', anchorKind: 'feature' }, features: ['base', 'hole'] })
  assert.match(feat, /<select aria-label="A feature"><option value="" selected="">—<\/option><option value="base">base<\/option><option value="hole">hole<\/option><\/select>/)
  assert.match(feat, /<button class="primary" disabled="">Send note/)
  assert.match(panel({ draft: { text: 'x', anchorKind: 'feature', feature: 'hole' } }), /<button class="primary">Send note/)
})

test('places picked for a region note are listed, each removable', () => {
  const html = panel({ draft: { text: 'x', places: [{ point: [1, 2.25, -3] }, { point: [4, 5, 6] }] }, picking: true })
  assert.match(html, /<button class="active"[^>]*>[\s\S]*?Done picking<\/button>/)
  assert.deepEqual([...html.matchAll(/<li><b>(\d)<\/b> ([^<]+)<button class="link" aria-label="Remove this place"/g)].map((m) => `${m[1]} ${m[2]}`), ['1 point (1.0, 2.3, -3.0)', '2 point (4.0, 5.0, 6.0)'])
  assert.match(html, /<button class="primary">Send note/)
  assert.match(panel({ draft: { places: [{ point: [0, 0, 0] }] } }), /Add a place<\/button>/)
})

test('the thread: each note with its status, anchor, priority and the agent’s answer', () => {
  const notes = [
    note('a', { anchor: { kind: 'region', point: [1, 2, 3], radius: 3 } }),
    note('b', { status: 'read', priority: 'info', anchor: { kind: 'feature', feature: 'hole' } }),
    note('c', { status: 'applied', reply: 'Done, made it round.', anchor: { kind: 'region', point: [0, 0, 0], radius: 3, also: [{ point: [1, 1, 1], radius: 3 }, { point: [2, 2, 2], radius: 3 }] } }),
    note('d', { status: 'declined', reply: 'The scan shows otherwise.' }),
    note('e', { priority: 'stop' }),
  ]
  const html = panel({ state: state({ notes }), selected: 'b' })
  assert.match(html, /<span class="chip chip-note-pending">2 · Queued<\/span><span class="chip chip-note-read">1 · In progress<\/span>/)
  assert.match(html, /<button class="link" aria-pressed="true">Hide done<\/button>/)
  assert.deepEqual(pairs(html), [
    'msg-pair: #1QueuedCorrectionpoint (1.0, 2.0, 3.0)text a09:05Not read yet: it reaches the agent at its next step.',
    'msg-pair selected: #2In progressInfoholetext b09:05The agent has read it and is working on it…',
    'msg-pair: #3DoneCorrection3 placestext c09:05AgentDoneDone, made it round.',
    'msg-pair: #4DeclinedCorrectionThe whole parttext d09:05AgentDeclinedThe scan shows otherwise.',
    'msg-pair: #5QueuedStopThe whole parttext e09:05Not read yet: it reaches the agent at its next step.',
  ])
  // A pending note's priority can be switched (not a stop); only region notes can be shown on the scan.
  assert.match(html, /<button class="link" title="Change to Info: until the agent reads it">Correction<\/button>/)
  assert.match(html, /<small>Stop<\/small>/)
  assert.equal(html.match(/aria-label="Show on the scan"/g)?.length, 2)
  assert.match(html, /<div class="msg agent outcome-declined">/)
})

test('done notes can be hidden, numbers kept', () => {
  const html = panel({ state: state({ notes: [note('a', { status: 'applied', reply: 'ok' }), note('b'), note('c', { status: 'declined', reply: 'no' })] }), hideDone: true })
  assert.match(html, /<button class="link" aria-pressed="false">Show 2 done<\/button>/)
  assert.deepEqual(pairs(html).map((p) => p.slice(0, 13)), ['msg-pair: #2Q'])
})

test('a long thread renders every note', () => {
  const notes = Array.from({ length: 250 }, (_, i) => note(`n${i}`))
  const html = panel({ state: state({ notes }) })
  assert.equal(pairs(html).length, 250)
  assert.match(html, /<b class="note-n">#250<\/b>/)
})

test('the quick note: kept inside the window, waiting for a place and text, showing a refusal', () => {
  ;(globalThis as { window?: unknown }).window = { innerWidth: 1000, innerHeight: 700 }
  try {
    const quick = (draft: Partial<Draft>, at: { x: number; y: number; failed?: string }) => render(h(QuickNote, { jobId: 'j1', at, draft: { ...EMPTY_DRAFT, ...draft }, setDraft: noop, onClose: noop }))
    const html = quick({}, { x: 900, y: 600 })
    assert.match(html, /^<div class="quick-note composer glass" style="left:600px;top:470px" role="dialog" aria-label="Note at the place clicked">/)
    assert.match(html, /<button class="primary" disabled="">Send note<\/button>/)
    assert.doesNotMatch(html, /class="warn"/)
    assert.match(quick({ text: 'x', places: [{ point: [0, 0, 0] }] }, { x: 10, y: 20 }), /style="left:10px;top:20px"[\s\S]*<button class="primary">Send note<\/button>/)
    assert.match(quick({ text: 'x' }, { x: 10, y: 20, failed: 'job gone' }), /<span class="warn">Could not send: job gone<\/span>/)
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
})

test('a refused note comes back to the composer only if it still waits empty for it', () => {
  let held: Draft = EMPTY_DRAFT
  const setDraft = (v: Draft | ((d: Draft) => Draft)) => void (held = typeof v === 'function' ? v(held) : v)
  const note: Draft = { ...EMPTY_DRAFT, text: 'thicker wall', priority: 'stop', radius: 5 }
  let restore = clearForSend(note, setDraft)
  assert.deepEqual([held.text, held.priority, held.radius], ['', 'stop', 5], 'emptied, its priority and radius kept')
  restore()
  assert.equal(held, note)
  // Another job opened meanwhile (the page resets the composer): nothing comes back.
  restore = clearForSend(note, setDraft)
  held = EMPTY_DRAFT
  restore()
  assert.equal(held, EMPTY_DRAFT)
  // A new note begun meanwhile is not overwritten.
  restore = clearForSend(note, setDraft)
  held = { ...held, text: 'another' }
  restore()
  assert.equal(held.text, 'another')
})
