// SPDX-License-Identifier: AGPL-3.0-only
// The job as its journal tells it: the one reading of the journal that the
// orchestrator (recovery, queue) and the pilot window share.
import type { AuthMode, EventMap, JobStatus, JournalEvent, NoteAnchor, NotePriority, RunMode, Stage } from './journal.ts'

export interface NoteState {
  noteId: string
  text: string
  priority: NotePriority
  anchor: NoteAnchor
  ts: string
  status: 'pending' | 'read' | 'applied' | 'declined'
  reply?: string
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
  notes: NoteState[]
  stopRequested: boolean
  /** A restart from the scan the person asked for while the job ran: done once the run ends. */
  restartRequested: EventMap['job.restart_requested'] | null
  /** The stop is the person accepting the model as it stands. */
  accepted: boolean
  /** Paused, with a resume asked that waits for a free parallel slot. */
  resumeWaiting: boolean
  /** Request ids from the pilot window already applied. */
  rids: Set<string>
  /** Runs begun so far, and the mode the next (or current) run takes. */
  attempts: number
  mode: RunMode
  /** The last run's deliverables, for a correction pass. */
  lastResult: { step: string; project: string } | null
  /** The snapshot the person took as the result, while no later run has made another. */
  chosenSnapshot: number | null
  created: string | null
  /** The latest end: why a run failed, was cancelled or needs review. */
  endReason: string | null
  /** What the job was before it was last queued: a cancelled correction pass puts it back (job.unqueued). */
  beforeQueued: { status: JobStatus; endReason: string | null; notes: NoteState[] } | null
  /** The tolerance profile the job is judged by; null: the default one. */
  profile: string | null
  lastValidation: EventMap['validation.result'] | null
  /** Whether the last result met its exit criteria, apart from its status (a person may accept it all the same); null: not known. */
  criteriaMet: boolean | null
  /** When the current (or last) run began and ended, and when its current stage began: ISO times. */
  runStarted: string | null
  runEnded: string | null
  stageStarted: string | null
  /** The model and billing chosen for the next run (null: the configured default)… */
  agentModel: string | null
  agentAuth: AuthMode | null
  /** …and what the current or last run used. */
  runModel: string | null
  runAuth: AuthMode | null
  /** The person's brief on the part, handed to the planner and every agent session. */
  brief: string | null
}

export const emptyJobState = (): JobState => ({
  jobId: null,
  scan: null,
  status: 'queued',
  stage: null,
  snapshots: 0,
  lastProject: null,
  lastToolId: 0,
  finished: null,
  progress: [],
  notes: [],
  stopRequested: false,
  restartRequested: null,
  accepted: false,
  resumeWaiting: false,
  rids: new Set(),
  attempts: 0,
  mode: 'fresh',
  lastResult: null,
  chosenSnapshot: null,
  created: null,
  endReason: null,
  beforeQueued: null,
  profile: null,
  lastValidation: null,
  criteriaMet: null,
  runStarted: null,
  runEnded: null,
  stageStarted: null,
  agentModel: null,
  agentAuth: null,
  runModel: null,
  runAuth: null,
  brief: null,
})

/** One event folded into the state, in place: a live reader keeps its state
 *  current event by event instead of reading the journal again. */
export function applyEvent(s: JobState, e: JournalEvent): JobState {
  switch (e.type) {
    case 'job.created':
      s.jobId = e.data.jobId
      s.scan = e.data.scan
      s.status = 'queued'
      s.created = e.ts
      s.profile = e.data.profile ?? null
      break
    case 'job.profile_set':
      s.profile = e.data.profile
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'validation.result':
      s.lastValidation = e.data
      break
    case 'job.brief_set':
      s.brief = e.data.text.trim() || null
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'job.agent_set':
      s.agentModel = e.data.model
      s.agentAuth = e.data.auth
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'agent.switched':
      s.runAuth = e.data.auth
      s.runModel = e.data.model
      break
    case 'job.queued':
      s.beforeQueued = { status: s.status, endReason: s.endReason, notes: s.notes }
      // A part started again from the scan is modelled from the scan alone: the notes on its earlier model are not
      // carried over (kept as applied, they excused places of a model that no longer had them, and a later session
      // put their ribs back on a part whose scan has none). A note left before the first run is still to come.
      if (e.data.mode === 'fresh' && s.attempts > 0) s.notes = []
      s.status = 'queued'
      s.mode = e.data.mode
      s.stopRequested = false
      s.restartRequested = null
      s.accepted = false
      s.resumeWaiting = false
      break
    case 'job.unqueued':
      // Notes left while it waited stay, after those the queueing had set aside.
      if (s.beforeQueued) Object.assign(s, s.beforeQueued, { notes: s.notes === s.beforeQueued.notes ? s.notes : [...s.beforeQueued.notes, ...s.notes] })
      break
    case 'job.restart_requested':
      s.restartRequested = e.data
      break
    case 'job.started':
      s.runStarted = e.ts
      s.runEnded = null
      s.status = 'running'
      s.mode = e.data.mode
      s.attempts = e.data.attempt
      s.runAuth = e.data.auth ?? null
      s.runModel = e.data.model ?? null
      s.finished = null
      s.stopRequested = false
      s.accepted = false
      s.resumeWaiting = false
      s.endReason = null
      break
    case 'job.recovered':
      s.runStarted = e.ts
      s.runEnded = null
      // A job paused when its process died stays paused, and a stop asked stands: the person has not said to go on.
      if (s.status !== 'paused') s.status = 'running'
      s.resumeWaiting = false
      break
    case 'job.paused':
      s.status = 'paused'
      s.resumeWaiting = false
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'job.resumed':
      s.status = 'running'
      s.resumeWaiting = false
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'job.resume_waiting':
      s.resumeWaiting = true
      break
    case 'request.ignored':
      s.rids.add(e.data.rid)
      break
    case 'job.stop_requested':
      s.resumeWaiting = false
      s.stopRequested = true
      if (e.data.accepted) s.accepted = true
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'job.finished':
      s.runEnded = e.ts
      s.status = e.data.status
      s.resumeWaiting = false
      s.lastResult = { step: e.data.step, project: e.data.project }
      s.chosenSnapshot = null
      s.endReason = e.data.reason ?? null
      s.criteriaMet = e.data.criteriaMet ?? null
      break
    case 'job.result_chosen':
      s.lastResult = { step: e.data.step, project: e.data.project }
      // A run recovered from here starts from the snapshot chosen, not one dropped after it.
      s.lastProject = { n: e.data.n, project: e.data.project }
      s.chosenSnapshot = e.data.n
      // A snapshot was never judged against the criteria.
      s.criteriaMet = null
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'job.approved':
      s.status = 'done'
      s.endReason = 'approved'
      if (e.data.rid) s.rids.add(e.data.rid)
      break
    case 'job.failed':
      s.runEnded = e.ts
      s.status = 'failed'
      s.resumeWaiting = false
      s.endReason = e.data.error
      break
    case 'stage.started':
      s.stage = e.data.stage
      s.stageStarted = e.ts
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
    case 'note.created':
      s.rids.add(e.data.noteId)
      s.notes.push({ noteId: e.data.noteId, text: e.data.text, priority: e.data.priority, anchor: e.data.anchor, ts: e.ts, status: 'pending' })
      break
    case 'note.priority_set': {
      if (e.data.rid) s.rids.add(e.data.rid)
      const n = s.notes.find((x) => x.noteId === e.data.noteId)
      if (n && n.status === 'pending' && n.priority !== 'stop') n.priority = e.data.priority
      break
    }
    case 'note.read': {
      const n = s.notes.find((x) => x.noteId === e.data.noteId)
      if (n && n.status === 'pending') n.status = 'read'
      break
    }
    case 'note.resolved': {
      const n = s.notes.find((x) => x.noteId === e.data.noteId)
      if (n) Object.assign(n, { status: e.data.outcome, reply: e.data.reply })
      break
    }
  }
  return s
}

/** The job as the journal tells it. A job with no end event is `running`
 *  (or `paused`): if its process is gone, it needs recovering. */
export const jobState = (events: JournalEvent[]): JobState => events.reduce(applyEvent, emptyJobState())

/** The snapshots still in the history: one taken as the result drops those after it that were made before the choice. */
export function keptSnapshots(events: JournalEvent[]): JournalEvent<'snapshot.created'>[] {
  const kept: JournalEvent<'snapshot.created'>[] = []
  // From the end: each choice cuts the snapshots before it with a higher number, the lowest cut so far applying further back.
  let cut = Infinity
  // A dropped project is journalled after its snapshot: seen first going backwards.
  const dropped = new Set<number>()
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.type === 'job.result_chosen') cut = Math.min(cut, (e as JournalEvent<'job.result_chosen'>).data.n)
    else if (e.type === 'snapshot.project_dropped') dropped.add((e as JournalEvent<'snapshot.project_dropped'>).data.n)
    else if (e.type === 'snapshot.created' && (e as JournalEvent<'snapshot.created'>).data.n <= cut) {
      const s = e as JournalEvent<'snapshot.created'>
      kept.push(dropped.has(s.data.n) ? { ...s, data: { ...s.data, project: null } } : s)
    }
  }
  return kept.reverse()
}
