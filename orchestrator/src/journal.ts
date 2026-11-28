// SPDX-License-Identifier: AGPL-3.0-only
// Append-only journal writer and the job state read back from it.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { EventMap, EventType, JobStatus, JournalEvent, Stage } from '../../shared/src/journal.ts'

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

export interface JobState {
  jobId: string | null
  scan: string | null
  status: JobStatus
  stage: Stage | null
  snapshots: number
  /** The newest snapshot that saved a project: where a recovery starts. */
  lastProject: { n: number; project: string } | null
  lastToolId: number
  finished: EventMap['agent.finished'] | null
  progress: string[]
}

/** The job as the journal tells it. A job with no end event is `running`
 *  (or `paused`): if its process is gone, it needs recovering. */
export function jobState(events: JournalEvent[]): JobState {
  const s: JobState = { jobId: null, scan: null, status: 'queued', stage: null, snapshots: 0, lastProject: null, lastToolId: 0, finished: null, progress: [] }
  for (const e of events) {
    switch (e.type) {
      case 'job.created':
        s.jobId = e.data.jobId
        s.scan = e.data.scan
        s.status = 'running'
        break
      case 'job.recovered':
      case 'job.resumed':
        s.status = 'running'
        break
      case 'job.paused':
        s.status = 'paused'
        break
      case 'job.finished':
        s.status = e.data.status
        break
      case 'job.failed':
        s.status = 'failed'
        break
      case 'stage.started':
        s.stage = e.data.stage
        break
      case 'snapshot.created':
        s.snapshots = Math.max(s.snapshots, e.data.n)
        if (e.data.project) s.lastProject = { n: e.data.n, project: e.data.project }
        break
      case 'tool.called':
        s.lastToolId = Math.max(s.lastToolId, e.data.id)
        break
      case 'agent.finished':
        s.finished = e.data
        break
      case 'progress.reported':
        s.progress.push(e.data.message)
        break
    }
  }
  return s
}
