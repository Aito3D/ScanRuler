// SPDX-License-Identifier: AGPL-3.0-only
// Append-only journal writer and the job state read back from it.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { EventMap, EventType, JournalEvent } from '../../shared/src/journal.ts'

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

export class Journal {
  readonly path: string
  private seq: number
  private listeners = new Set<(e: JournalEvent) => void>()

  constructor(path: string) {
    this.path = path
    mkdirSync(dirname(path), { recursive: true })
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
