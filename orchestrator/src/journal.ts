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

const states = new Map<string, { key: string; state: JobState }>()
/** A journal's job state, read again only when the file changed: the queue and the window ask every second,
 *  and most journals are done growing. Shared: callers must not change it. */
export function cachedJobState(path: string): JobState {
  const st = statSync(path, { throwIfNoEntry: false })
  if (!st) {
    states.delete(path)
    return jobState([])
  }
  const key = `${st.size}:${st.mtimeMs}`
  let hit = states.get(path)
  if (hit?.key !== key) states.set(path, (hit = { key, state: jobState(readJournal(path)) }))
  return hit.state
}

export class Journal {
  readonly path: string
  private seq: number
  private listeners = new Set<(e: JournalEvent) => void>()

  constructor(path: string) {
    this.path = path
    mkdirSync(dirname(path), { recursive: true })
    endTornLine(path)
    const events = readJournal(path)
    this.seq = events.length ? events[events.length - 1].seq : 0
  }

  append<T extends EventType>(type: T, data: EventMap[T]): JournalEvent<T> {
    const event = { seq: ++this.seq, ts: new Date().toISOString(), type, data } as JournalEvent<T>
    // Synchronous so the line is on disk before the next tool call goes through.
    appendFileSync(this.path, `${JSON.stringify(event)}\n`)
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
