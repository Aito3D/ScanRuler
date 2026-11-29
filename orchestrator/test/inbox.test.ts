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
