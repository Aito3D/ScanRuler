// SPDX-License-Identifier: AGPL-3.0-only
// The job as its journal tells it: the one reading of the journal that the
// orchestrator (recovery, queue) and the pilot window share.
import type { EventMap, JobStatus, JournalEvent, Stage } from './journal.ts'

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
