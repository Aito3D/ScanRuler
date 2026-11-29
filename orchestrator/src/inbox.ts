// SPDX-License-Identifier: AGPL-3.0-only
// What the pilot window asks of a job: notes, pause, resume, stop. The window's
// server appends each request to jobs/<jobId>/inbox.jsonl; the job's own process
// reads the file and turns each request into journal events, once (request ids
// already in the journal are skipped, so a recovered job does not apply a
// request twice). Only the job's process writes its journal.
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import type { AuthMode, NoteAnchor, NotePriority } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import type { Journal } from './journal.ts'

export type InboxRequest =
  | { rid: string; type: 'note'; text: string; priority: NotePriority; anchor: NoteAnchor }
  | { rid: string; type: 'pause' | 'resume' | 'stop' | 'accept' }
  /** Never in an inbox: only an ended job is approved, and the queue writes its journal. */
  | { rid: string; type: 'approve' }
  /** Never in an inbox either: an earlier snapshot taken as an ended job's result. */
  | { rid: string; type: 'choose'; n: number }
  | { rid: string; type: 'profile'; profile: string }
  | { rid: string; type: 'agent'; model: string | null; auth: AuthMode | null }
  | { rid: string; type: 'brief'; text: string }
  | { rid: string; type: 'note_priority'; noteId: string; priority: 'info' | 'correction' }

const PRIORITIES: NotePriority[] = ['info', 'correction', 'stop']
export const NOTE_TEXT_MAX = 4000
/** A region note's reach, mm. */
const RADIUS_MAX = 1000

/** Places one region note may point at, besides its first. */
const PLACES_MAX = 20
const place = (p: any) => Boolean(p) && vec3(p.point) && typeof p.radius === 'number' && p.radius > 0 && p.radius <= RADIUS_MAX && (p.normal === undefined || vec3(p.normal))
const vec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))

/** A request as the window sent it, checked field by field; throws a message for the window. */
export function parseRequest(raw: unknown): InboxRequest {
  if (!raw || typeof raw !== 'object') throw new Error('expected an object')
  const r = raw as Record<string, any>
  const rid = typeof r.rid === 'string' && /^[\w-]{8,64}$/.test(r.rid) ? r.rid : randomUUID()
  if (r.type === 'pause' || r.type === 'resume' || r.type === 'stop' || r.type === 'accept' || r.type === 'approve') return { rid, type: r.type }
  if (r.type === 'choose') {
    if (!Number.isInteger(r.n) || r.n < 0) throw new Error('n: the snapshot to take as the result')
    return { rid, type: 'choose', n: r.n }
  }
  if (r.type === 'profile') {
    if (typeof r.profile !== 'string' || !/^[\w-]{1,40}$/.test(r.profile)) throw new Error('profile: a profile name')
    return { rid, type: 'profile', profile: r.profile }
  }
  if (r.type === 'brief') {
    const text = typeof r.text === 'string' ? r.text.trim() : null
    if (text === null || text.length > NOTE_TEXT_MAX) throw new Error(`text: up to ${NOTE_TEXT_MAX} characters`)
    return { rid, type: 'brief', text }
  }
  if (r.type === 'note_priority') {
    if (typeof r.noteId !== 'string' || !/^[\w-]{8,64}$/.test(r.noteId)) throw new Error('noteId: the note to change')
    // A stop note has already asked for the stop: only info and correction trade places.
    if (r.priority !== 'info' && r.priority !== 'correction') throw new Error('priority: info or correction')
    return { rid, type: 'note_priority', noteId: r.noteId, priority: r.priority }
  }
  if (r.type === 'agent') {
    if (r.model !== null && (typeof r.model !== 'string' || !/^[\w.:\[\]-]{1,80}$/.test(r.model))) throw new Error('model: a model id, or null for the default')
    if (r.auth !== null && r.auth !== 'subscription' && r.auth !== 'api_key') throw new Error('auth: subscription, api_key, or null for the default')
    return { rid, type: 'agent', model: r.model, auth: r.auth }
  }
  if (r.type !== 'note') throw new Error('type: note, pause, resume, stop, accept, approve, choose, profile, brief, note_priority or agent')
  const text = typeof r.text === 'string' ? r.text.trim() : ''
  if (!text || text.length > NOTE_TEXT_MAX) throw new Error(`text: 1 to ${NOTE_TEXT_MAX} characters`)
  if (!PRIORITIES.includes(r.priority)) throw new Error('priority: info, correction or stop')
  const a = r.anchor ?? { kind: 'part' }
  let anchor: NoteAnchor
  if (a.kind === 'part') anchor = { kind: 'part' }
  else if (a.kind === 'feature' && typeof a.feature === 'string' && a.feature.trim() && a.feature.length <= 200) anchor = { kind: 'feature', feature: a.feature.trim() }
  else if (a.kind === 'region' && place(a) && (a.also === undefined || (Array.isArray(a.also) && a.also.length <= PLACES_MAX && a.also.every(place))))
    anchor = {
      kind: 'region',
      point: a.point,
      radius: a.radius,
      ...(a.normal ? { normal: a.normal } : {}),
      ...(a.also?.length ? { also: a.also.map((p: any) => ({ point: p.point, radius: p.radius, ...(p.normal ? { normal: p.normal } : {}) })) } : {}),
    }
  else throw new Error(`anchor: { kind: part } | { kind: feature, feature } | { kind: region, point: [x, y, z], radius, normal?, also?: up to ${PLACES_MAX} more { point, radius, normal? } }`)
  return { rid, type: 'note', text, priority: r.priority, anchor }
}

export function appendRequest(path: string, req: InboxRequest): void {
  appendFileSync(path, `${JSON.stringify({ ...req, ts: new Date().toISOString() })}\n`)
}

/** Reads the inbox as it grows and journals each new request. */
export function watchInbox(path: string, journal: Journal, state: JobState, everyMs = 250): () => void {
  let offset = 0
  let partial = ''
  const apply = (req: InboxRequest) => {
    if (state.rids.has(req.rid)) return
    switch (req.type) {
      case 'note':
        journal.append('note.created', { noteId: req.rid, text: req.text, priority: req.priority, anchor: req.anchor })
        if (req.priority === 'stop') journal.append('job.stop_requested', { noteId: req.rid })
        break
      case 'note_priority':
        journal.append('note.priority_set', { noteId: req.noteId, priority: req.priority, rid: req.rid })
        break
      case 'pause':
        if (state.status === 'running') journal.append('job.paused', { rid: req.rid })
        break
      case 'resume':
        if (state.status === 'paused') journal.append('job.resumed', { rid: req.rid })
        break
      case 'stop':
        if (!state.stopRequested) journal.append('job.stop_requested', { rid: req.rid })
        break
      case 'accept':
        // Also after a plain stop: the person may still say the model is good.
        if (!state.accepted) journal.append('job.stop_requested', { rid: req.rid, accepted: true })
        break
      case 'profile':
        journal.append('job.profile_set', { profile: req.profile, rid: req.rid })
        break
      case 'brief':
        // A running agent already has its brief; this one is for the job's next run.
        journal.append('job.brief_set', { text: req.text, rid: req.rid })
        break
      case 'agent':
        // The run reads it from the job's state and switches its agent at the next safe point.
        journal.append('job.agent_set', { model: req.model, auth: req.auth, rid: req.rid })
        break
    }
  }
  const pump = () => {
    if (!existsSync(path)) return
    const size = statSync(path).size
    if (size <= offset) return
    const fd = openSync(path, 'r')
    const buf = Buffer.alloc(size - offset)
    readSync(fd, buf, 0, buf.length, offset)
    closeSync(fd)
    offset = size
    const lines = (partial + buf.toString('utf8')).split('\n')
    partial = lines.pop() ?? ''
    for (const line of lines) {
      try {
        if (line.trim()) apply(parseRequest(JSON.parse(line)))
      } catch {
        // A line the window's server should never have written: skipped, not fatal.
      }
    }
  }
  pump()
  const timer = setInterval(pump, everyMs)
  return () => {
    pump()
    clearInterval(timer)
  }
}
