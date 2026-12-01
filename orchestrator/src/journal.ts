// SPDX-License-Identifier: AGPL-3.0-only
// Append-only journal writer and the job state read back from it.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EventMap, EventType, JournalEvent } from '../../shared/src/journal.ts'
import { jobState, type JobState } from '../../shared/src/jobState.ts'

export type { EventMap, EventType, JournalEvent }

export function readJournal(path: string): JournalEvent[] {
  if (!existsSync(path)) return []
  const events: JournalEvent[] = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      // A process killed mid-write leaves at most a torn last line: skip it.
    }
  }
  return events
}

/** A job folder's name: no slashes, and not `.` or `..`, which would name jobs/ itself or the repository. */
export const JOB_ID = /^(?!\.+$)[\w.-]+$/

export const journalOf = (root: string, jobId: string) => join(root, 'jobs', jobId, 'journal.jsonl')

/** A process killed mid-write leaves a torn last line: ending it keeps the next line from being glued onto it (and lost). */
export function endTornLine(path: string): void {
  const size = statSync(path, { throwIfNoEntry: false })?.size
  if (!size) return
  const last = Buffer.alloc(1)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, last, 0, 1, size - 1)
  } finally {
    closeSync(fd)
  }
  if (last[0] !== 0x0a) appendFileSync(path, '\n')
}

/** What is known of each journal as it last was on disk: its job state and values derived from its events
 *  (the window's summary, the API spend), each worked out once per change of the file. */
const known = new Map<string, { key: string; state?: JobState; derived: Map<string, unknown> }>()
/** The events of the journals read last, so the queue, the window and the billing that all look after a
 *  change read the file once between them. Few: every job's events in memory would grow without end. */
const EVENTS_KEPT = 8
const recent = new Map<string, { key: string; events: JournalEvent[] }>()

const entryOf = (path: string) => {
  const st = statSync(path, { throwIfNoEntry: false })
  if (!st) {
    known.delete(path)
    recent.delete(path)
    return null
  }
  const key = `${st.size}:${st.mtimeMs}`
  let hit = known.get(path)
  if (hit?.key !== key) known.set(path, (hit = { key, derived: new Map() }))
  return hit
}

/** A journal's events, read again only when the file changed. Shared: callers must not change them. */
export function cachedEvents(path: string): JournalEvent[] {
  const entry = entryOf(path)
  if (!entry) return []
  let hit = recent.get(path)
  if (hit?.key !== entry.key) hit = { key: entry.key, events: readJournal(path) }
  // Most recently used last, so the first is the one to forget.
  recent.delete(path)
  recent.set(path, hit)
  while (recent.size > EVENTS_KEPT) recent.delete(recent.keys().next().value!)
  return hit.events
}

/** A journal's job state, read again only when the file changed: the queue and the window ask every second,
 *  and most journals are done growing. Shared: callers must not change it. */
export function cachedJobState(path: string): JobState {
  const entry = entryOf(path)
  if (!entry) return jobState([])
  return (entry.state ??= jobState(cachedEvents(path)))
}

/** `make(events)` for a journal, worked out again only when the file changed; `name` tells the values apart. */
export function cachedDerived<T>(path: string, name: string, make: (events: JournalEvent[]) => T): T {
  const entry = entryOf(path)
  if (!entry) return make([])
  if (!entry.derived.has(name)) entry.derived.set(name, make(cachedEvents(path)))
  return entry.derived.get(name) as T
}

export class Journal {
  readonly path: string
  private seq: number
  /** The file's size after our last write: any other size means another writer appended (the queue, a recovery). */
  private size: number
  private listeners = new Set<(e: JournalEvent) => void>()

  constructor(path: string) {
    this.path = path
    mkdirSync(dirname(path), { recursive: true })
    endTornLine(path)
    const events = readJournal(path)
    this.seq = events.reduce((m, e) => Math.max(m, e.seq), 0)
    this.size = statSync(path, { throwIfNoEntry: false })?.size ?? 0
  }

  append<T extends EventType>(type: T, data: EventMap[T]): JournalEvent<T> {
    // Another writer's events since ours: seq goes on from the file's, or two events would share one and a window
    // reconnecting "after seq" would miss the later (25 doubles in one real journal).
    if ((statSync(this.path, { throwIfNoEntry: false })?.size ?? 0) !== this.size) this.seq = readJournal(this.path).reduce((m, e) => Math.max(m, e.seq), this.seq)
    const event = { seq: ++this.seq, ts: new Date().toISOString(), type, data } as JournalEvent<T>
    const line = `${JSON.stringify(event)}\n`
    // Synchronous so the line is on disk before the next tool call goes through.
    appendFileSync(this.path, line)
    this.size = statSync(this.path).size
    for (const listen of this.listeners) listen(event as JournalEvent)
    return event
  }

  onEvent(listen: (e: JournalEvent) => void): () => void {
    this.listeners.add(listen)
    return () => this.listeners.delete(listen)
  }

  events(): JournalEvent[] {
    return readJournal(this.path)
  }
}

export { applyEvent, emptyJobState, jobState, type JobState, type NoteState } from '../../shared/src/jobState.ts'
