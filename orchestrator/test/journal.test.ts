// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal, jobState, readJournal } from '../src/journal.ts'

const fresh = () => new Journal(join(mkdtempSync(join(tmpdir(), 'eitri-journal-')), 'jobs', 'j1', 'journal.jsonl'))

test('appends numbered events and reads them back; a reopened journal keeps counting', () => {
  const j = fresh()
  j.append('job.created', { jobId: 'j1', scan: '/s.stl', units: 'mm' })
  j.append('stage.started', { stage: 'ingest' })
  const again = new Journal(j.path)
  const e = again.append('stage.finished', { stage: 'ingest', ok: true })
  assert.equal(e.seq, 3)
  assert.deepEqual(readJournal(j.path).map((x) => x.type), ['job.created', 'stage.started', 'stage.finished'])
})

test('a torn last line from a killed process is skipped', () => {
  const j = fresh()
  j.append('job.created', { jobId: 'j1', scan: '/s.stl', units: 'mm' })
  appendFileSync(j.path, '{"seq":2,"ts":"x","type":"tool.ca')
  assert.equal(readJournal(j.path).length, 1)
  assert.equal(new Journal(j.path).append('stage.started', { stage: 'build' }).seq, 2)
})

test('listeners see each event as it is written', () => {
  const j = fresh()
  const seen: string[] = []
  const off = j.onEvent((e) => seen.push(e.type))
  j.append('job.created', { jobId: 'j1', scan: '/s.stl', units: 'mm' })
  off()
  j.append('stage.started', { stage: 'ingest' })
  assert.deepEqual(seen, ['job.created'])
})

test('job state: status, last saved project, call ids, hand-over', () => {
  const j = fresh()
  j.append('job.created', { jobId: 'j1', scan: '/s.stl', units: 'mm' })
  assert.equal(jobState(j.events()).status, 'queued')
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('tool.called', { id: 7, tool: 'reverse_feature_add', args: {}, by: 'agent' })
  j.append('snapshot.created', { n: 1, afterTool: 'x', dir: '/d1', model: null, project: '/d1/p.scanruler', features: [], metrics: null, scanPose: null })
  j.append('snapshot.created', { n: 2, afterTool: 'y', dir: '/d2', model: null, project: null, features: [], metrics: null, scanPose: null })
  let s = jobState(j.events())
  assert.equal(s.status, 'running')
  assert.equal(s.snapshots, 2)
  assert.deepEqual(s.lastProject, { n: 1, project: '/d1/p.scanruler' })
  assert.equal(s.lastToolId, 7)
  j.append('job.paused', {})
  assert.equal(jobState(j.events()).status, 'paused')
  j.append('agent.finished', { summary: 's', features: [], roundings: [] })
  j.append('job.finished', { status: 'needs_review', step: '/a.step', project: '/a.scanruler', durationMs: 1 })
  s = jobState(j.events())
  assert.equal(s.status, 'needs_review')
  assert.ok(s.finished)
})

test('job state keeps when the current run and stage began and when the run ended', () => {
  const j = fresh()
  j.append('job.created', { jobId: 'j1', scan: '/s.stl', units: 'mm' })
  assert.equal(jobState(j.events()).runStarted, null)
  const started = j.append('job.started', { mode: 'fresh', attempt: 1 })
  const stage = j.append('stage.started', { stage: 'build' })
  let s = jobState(j.events())
  assert.deepEqual([s.runStarted, s.stageStarted, s.runEnded], [started.ts, stage.ts, null])
  const end = j.append('job.finished', { status: 'done', step: '/a', project: '/b', durationMs: 1 })
  s = jobState(j.events())
  assert.equal(s.runEnded, end.ts)
  j.append('job.queued', { reason: 'notes', mode: 'correction' })
  const again = j.append('job.started', { mode: 'correction', attempt: 2 })
  s = jobState(j.events())
  assert.deepEqual([s.runStarted, s.runEnded], [again.ts, null], 'a new run starts the clock again')
})

test('a part started again from the scan drops the notes on its earlier model; a note left before the first run stays', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-notes-'))
  const j = new Journal(join(dir, 'journal.jsonl'))
  const note = (noteId: string) => j.append('note.created', { noteId, text: 'add ribs', priority: 'info', anchor: { kind: 'part' } })
  j.append('job.created', { jobId: 'j', scan: '/s.stl', units: 'mm' })
  note('before')
  j.append('job.queued', { reason: 'new', mode: 'fresh' })
  assert.deepEqual(jobState(j.events()).notes.map((n) => n.noteId), ['before'], 'the first queueing keeps what was left before it')
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  j.append('note.resolved', { noteId: 'before', outcome: 'applied', reply: 'ribs added' })
  j.append('job.queued', { reason: 'notes', mode: 'correction' })
  assert.equal(jobState(j.events()).notes.length, 1, 'a correction pass carries the notes on')
  j.append('job.started', { mode: 'correction', attempt: 2 })
  j.append('job.queued', { reason: 'started again from the scan by the person', mode: 'fresh' })
  assert.deepEqual(jobState(j.events()).notes, [])
  note('after')
  assert.deepEqual(jobState(j.events()).notes.map((n) => n.noteId), ['after'], 'a note left for the new run is kept')
  j.append('job.unqueued', { reason: 'cancelled' })
  assert.deepEqual(jobState(j.events()).notes.map((n) => n.noteId), ['before', 'after'], 'a restart taken back gives the notes back')
})
