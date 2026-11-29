// SPDX-License-Identifier: AGPL-3.0-only
// The session journal: jobs/<jobId>/journal.jsonl, one event per line, append
// only. The single source of truth the pilot window, resume and the report are
// built from. Shared by the orchestrator and the pilot, so it holds types only.

export type Stage = 'ingest' | 'analyze' | 'plan' | 'build' | 'validate' | 'correct' | 'export'
export type JobStatus = 'queued' | 'running' | 'paused' | 'needs_review' | 'done' | 'failed'
export type Support = 'measured' | 'partly_supported' | 'inferred'

/** How a run begins: from the scan, from the last checkpoint after a crash, or
 *  from the last result to apply notes left on it. */
export type RunMode = 'fresh' | 'recover' | 'correction'

export type NotePriority = 'info' | 'correction' | 'stop'

/** Where a note points. A region is in the scan file's own coordinates, so it
 *  stays put for the whole job whatever alignment the app applies. */
export type NoteAnchor =
  | { kind: 'region'; point: [number, number, number]; normal?: [number, number, number]; radius: number }
  | { kind: 'feature'; feature: string }
  | { kind: 'part' }

export interface Usage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export interface Metrics {
  /** Share of the scan within tolerance, %. */
  withinPct?: number
  tolerance?: number
  rms?: number
  p95?: number
  bodies?: number
}

/** Payload of each event type. */
export interface EventMap {
  /** The job exists and waits in the queue. */
  'job.created': { jobId: string; scan: string; units: string; source?: string }
  /** Back in the queue: re-queued by the person, or for a correction pass after notes on the result. */
  'job.queued': { reason: string; mode: RunMode }
  /** A run begins: from the scan, or (correction) from the last exported project and its feature history. */
  'job.started': { mode: RunMode; attempt: number }
  /** A job picked up again after its process died, from its last saved project. */
  'job.recovered': { fromSnapshot: number | null; project: string | null }
  /** rid: the pilot window's request id, so a request is applied once even after a recovery. */
  'job.paused': { rid?: string }
  'job.resumed': { rid?: string }
  /** A clean halt asked for: by the controls, or by a note of priority stop. */
  'job.stop_requested': { rid?: string; noteId?: string }
  'job.finished': { status: 'done' | 'needs_review'; step: string; project: string; durationMs: number; reason?: string }
  'job.failed': { error: string; durationMs: number }
  'stage.started': { stage: Stage }
  'stage.finished': { stage: Stage; ok: boolean; info?: Record<string, unknown> }
  /** The agent's own text between tool calls: what it is doing and why. */
  'agent.message': { text: string }
  /** What the agent handed over with finish_job. */
  'agent.finished': {
    summary: string
    features: { name: string; support: Support; basis?: string }[]
    roundings: { what: string; measured: number; nominal: number; why: string }[]
  }
  'agent.ended': { ok: boolean; exitCode: number | null; timedOut: boolean; summary: string; turns: number }
  'tool.called': { id: number; tool: string; args: unknown; by: 'agent' | 'orchestrator' }
  'tool.result': { id: number; tool: string; ok: boolean; ms: number; text: string; truncated: boolean; images: number }
  'snapshot.created': {
    n: number
    afterTool: string
    dir: string
    model: string | null
    project: string | null
    features: unknown
    metrics: Metrics | null
    /** The alignment the app applied to the scan (p' = R p + t, R row-major):
     *  the scan file's coordinates moved into the model's frame. */
    scanPose: { r: number[]; t: number[] } | null
  }
  'validation.result': { metrics: Metrics; met: boolean }
  'progress.reported': { stage?: Stage; message: string }
  'note.created': { noteId: string; text: string; priority: NotePriority; anchor: NoteAnchor }
  /** Handed to the agent, as it was handed: a region placed on the model as it then stood. */
  'note.read': { noteId: string; as?: unknown }
  'note.resolved': { noteId: string; outcome: 'applied' | 'declined'; reply: string }
  'question.opened': { questionId: string; question: string; assumption: string }
  'question.answered': { questionId: string; answer: string }
  'usage.recorded': { usage: Usage; model?: string; turn: number; total?: boolean; costUsd?: number }
}

export type EventType = keyof EventMap

export type JournalEvent<T extends EventType = EventType> = {
  [K in T]: { seq: number; ts: string; type: K; data: EventMap[K] }
}[T]
