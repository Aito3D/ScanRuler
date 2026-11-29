// SPDX-License-Identifier: AGPL-3.0-only
// What the pilot window asks of a job: notes, pause, resume, stop. The window's
// server appends each request to jobs/<jobId>/inbox.jsonl; the job's own process
// reads the file and turns each request into journal events, once (request ids
// already in the journal are skipped, so a recovered job does not apply a
// request twice). Only the job's process writes its journal.
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import type { NoteAnchor, NotePriority } from '../../shared/src/journal.ts'
import type { JobState } from '../../shared/src/jobState.ts'
import type { Journal } from './journal.ts'

export type InboxRequest =
  | { rid: string; type: 'note'; text: string; priority: NotePriority; anchor: NoteAnchor }
  | { rid: string; type: 'pause' | 'resume' | 'stop' }
  | { rid: string; type: 'profile'; profile: string }

const PRIORITIES: NotePriority[] = ['info', 'correction', 'stop']
export const NOTE_TEXT_MAX = 4000
/** A region note's reach, mm. */
const RADIUS_MAX = 1000

const vec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))

/** A request as the window sent it, checked field by field; throws a message for the window. */
export function parseRequest(raw: unknown): InboxRequest {
  if (!raw || typeof raw !== 'object') throw new Error('expected an object')
  const r = raw as Record<string, any>
  const rid = typeof r.rid === 'string' && /^[\w-]{8,64}$/.test(r.rid) ? r.rid : randomUUID()
  if (r.type === 'pause' || r.type === 'resume' || r.type === 'stop') return { rid, type: r.type }
  if (r.type === 'profile') {
    if (typeof r.profile !== 'string' || !/^[\w-]{1,40}$/.test(r.profile)) throw new Error('profile: a profile name')
    return { rid, type: 'profile', profile: r.profile }
  }
  if (r.type !== 'note') throw new Error('type: note, pause, resume or stop')
  const text = typeof r.text === 'string' ? r.text.trim() : ''
  if (!text || text.length > NOTE_TEXT_MAX) throw new Error(`text: 1 to ${NOTE_TEXT_MAX} characters`)
  if (!PRIORITIES.includes(r.priority)) throw new Error('priority: info, correction or stop')
  const a = r.anchor ?? { kind: 'part' }
  let anchor: NoteAnchor
  if (a.kind === 'part') anchor = { kind: 'part' }
  else if (a.kind === 'feature' && typeof a.feature === 'string' && a.feature.trim() && a.feature.length <= 200) anchor = { kind: 'feature', feature: a.feature.trim() }
  else if (a.kind === 'region' && vec3(a.point) && typeof a.radius === 'number' && a.radius > 0 && a.radius <= RADIUS_MAX && (a.normal === undefined || vec3(a.normal)))
    anchor = { kind: 'region', point: a.point, radius: a.radius, ...(a.normal ? { normal: a.normal } : {}) }
  else throw new Error('anchor: { kind: part } | { kind: feature, feature } | { kind: region, point: [x, y, z], radius, normal? }')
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
      case 'pause':
        if (state.status === 'running') journal.append('job.paused', { rid: req.rid })
        break
      case 'resume':
        if (state.status === 'paused') journal.append('job.resumed', { rid: req.rid })
        break
      case 'stop':
        if (!state.stopRequested) journal.append('job.stop_requested', { rid: req.rid })
        break
      case 'profile':
        journal.append('job.profile_set', { profile: req.profile, rid: req.rid })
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
