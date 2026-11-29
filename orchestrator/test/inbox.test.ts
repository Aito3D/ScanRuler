// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendRequest, parseRequest, watchInbox } from '../src/inbox.ts'
import { Journal, applyEvent, jobState } from '../src/journal.ts'

test('requests are checked field by field', () => {
  assert.equal(parseRequest({ type: 'pause' }).type, 'pause')
  const n = parseRequest({ type: 'note', text: ' Le trou fait Ø10 ', priority: 'correction', anchor: { kind: 'region', point: [1, 2, 3], radius: 3 } })
  assert.equal(n.type === 'note' && n.text, 'Le trou fait Ø10')
  assert.equal(parseRequest({ type: 'note', text: 'x', priority: 'info' }).type, 'note', 'anchor defaults to the whole part')
  for (const bad of [
    null,
    { type: 'delete' },
    { type: 'note', text: '', priority: 'info' },
    { type: 'note', text: 'x'.repeat(5000), priority: 'info' },
    { type: 'note', text: 'x', priority: 'urgent' },
    { type: 'note', text: 'x', priority: 'info', anchor: { kind: 'region', point: [1, 2], radius: 3 } },
    { type: 'note', text: 'x', priority: 'info', anchor: { kind: 'region', point: [1, 2, NaN], radius: 3 } },
    { type: 'note', text: 'x', priority: 'info', anchor: { kind: 'region', point: [1, 2, 3], radius: -1 } },
    { type: 'note', text: 'x', priority: 'info', anchor: { kind: 'region', point: [1, 2, 3], radius: 3, also: [{ point: [1, 2], radius: 3 }] } },
    { type: 'note', text: 'x', priority: 'info', anchor: { kind: 'region', point: [1, 2, 3], radius: 3, also: Array(21).fill({ point: [1, 2, 3], radius: 3 }) } },
  ])
    assert.throws(() => parseRequest(bad), JSON.stringify(bad))
})

test('the inbox is journaled once, even when read again after a recovery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-inbox-'))
  const inbox = join(dir, 'inbox.jsonl')
  const journal = new Journal(join(dir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  appendRequest(inbox, parseRequest({ type: 'note', text: 'a', priority: 'info' }))
  appendRequest(inbox, parseRequest({ type: 'pause' }))
  appendRequest(inbox, parseRequest({ type: 'resume' }))
  appendRequest(inbox, parseRequest({ type: 'note', text: 'halt', priority: 'stop' }))
  watchInbox(inbox, journal, live)()
  // A recovered process starts reading the same inbox from the top.
  const again = jobState(journal.events())
  watchInbox(inbox, journal, again)()
  const types = journal.events().map((e) => e.type)
  assert.deepEqual(types, ['job.created', 'job.started', 'note.created', 'job.paused', 'job.resumed', 'note.created', 'job.stop_requested'])
  const s = jobState(journal.events())
  assert.equal(s.notes.length, 2)
  assert.ok(s.stopRequested)
})

test('note lifecycle in the job state: pending, read, applied or declined', () => {
  const j = new Journal(join(mkdtempSync(join(tmpdir(), 'eitri-inbox-')), 'journal.jsonl'))
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  j.append('note.created', { noteId: 'n1', text: 'a', priority: 'correction', anchor: { kind: 'part' } })
  assert.equal(jobState(j.events()).notes[0].status, 'pending')
  j.append('note.read', { noteId: 'n1' })
  assert.equal(jobState(j.events()).notes[0].status, 'read')
  j.append('note.resolved', { noteId: 'n1', outcome: 'declined', reply: 'no' })
  const n = jobState(j.events()).notes[0]
  assert.deepEqual([n.status, n.reply], ['declined', 'no'])
})

test('a region note can point at several places', () => {
  const n = parseRequest({ type: 'note', text: 'Both lugs are worn', priority: 'correction', anchor: { kind: 'region', point: [1, 2, 3], radius: 3, also: [{ point: [4, 5, 6], radius: 2, normal: [0, 0, 1], extra: 'dropped' }] } })
  assert.deepEqual(n.type === 'note' && n.anchor, { kind: 'region', point: [1, 2, 3], radius: 3, also: [{ point: [4, 5, 6], radius: 2, normal: [0, 0, 1] }] })
})

test('a pending correction note can become information, not once the agent has read it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-inbox-'))
  const inbox = join(dir, 'inbox.jsonl')
  const journal = new Journal(join(dir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  appendRequest(inbox, { rid: 'note-0001', type: 'note', text: 'a', priority: 'correction', anchor: { kind: 'part' } })
  appendRequest(inbox, parseRequest({ type: 'note_priority', noteId: 'note-0001', priority: 'info' }))
  watchInbox(inbox, journal, live)()
  assert.equal(live.notes[0].priority, 'info')
  journal.append('note.read', { noteId: 'note-0001' })
  journal.append('note.priority_set', { noteId: 'note-0001', priority: 'correction' })
  assert.equal(jobState(journal.events()).notes[0].priority, 'info')
  assert.throws(() => parseRequest({ type: 'note_priority', noteId: 'note-0001', priority: 'stop' }))
})

test('accepting the model stops the run as approved, even after a plain stop', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-inbox-'))
  const inbox = join(dir, 'inbox.jsonl')
  const journal = new Journal(join(dir, 'journal.jsonl'))
  journal.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  journal.append('job.started', { mode: 'fresh', attempt: 1 })
  const live = jobState(journal.events())
  journal.onEvent((e) => applyEvent(live, e))
  appendRequest(inbox, parseRequest({ type: 'stop' }))
  appendRequest(inbox, parseRequest({ type: 'accept' }))
  appendRequest(inbox, parseRequest({ type: 'accept' }))
  watchInbox(inbox, journal, live)()
  assert.equal(journal.events().filter((e) => e.type === 'job.stop_requested').length, 2, 'the second accept is a repeat')
  assert.ok(live.stopRequested && live.accepted)
})
