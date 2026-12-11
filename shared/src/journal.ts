// SPDX-License-Identifier: AGPL-3.0-only
// The session journal: jobs/<jobId>/journal.jsonl, one event per line, append
// only. The single source of truth the pilot window, resume and the report are
// built from. Shared by the orchestrator and the pilot, so it holds types only.

export type Stage = 'ingest' | 'analyze' | 'plan' | 'align' | 'study' | 'build' | 'validate' | 'correct' | 'export'
export type JobStatus = 'queued' | 'running' | 'paused' | 'needs_review' | 'done' | 'failed'
export type Support = 'measured' | 'partly_supported' | 'inferred'

/** How a run begins: from the scan, from the last checkpoint after a crash, or
 *  from the last result to apply notes left on it. */
export type RunMode = 'fresh' | 'recover' | 'correction'

export type NotePriority = 'info' | 'correction' | 'stop'

/** Who pays for the agent: this machine's Claude subscription (its usage quota) or an API key (its credits). */
export type AuthMode = 'subscription' | 'api_key'

/** One more place a region note points at, beside its first. */
export interface NotePlace {
  point: [number, number, number]
  normal?: [number, number, number]
  radius: number
}

/** Where a note points. A region is in the scan file's own coordinates, so it
 *  stays put for the whole job whatever alignment the app applies. */
export type NoteAnchor =
  | { kind: 'region'; point: [number, number, number]; normal?: [number, number, number]; radius: number; also?: NotePlace[] }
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
  /** |scan − model| at the 99th percentile, mm: the "maximum deviation" a stray scan point cannot set. */
  p99?: number
  /** Excess + missing material, % of the model's volume. */
  volumeErrorPct?: number
  /** The deepest place the review finds wrong, mm: a hole not cut or a boss not added, which shares and percentiles over the whole scan hide. */
  worstPlace?: number
  /** Places left out of worstPlace and volumeErrorPct: the person asked for the difference (a note there, the brief), or the scan lacks what the model restores. */
  excused?: { kind: string; mm3?: number; maxDepth?: number; at?: number[]; why: string }[]
  /** Places still counted against the model that the agent explains: the scan or this one part is not the design there (a scan defect, warp, lean, wear). For the person to judge; the verdict does not move. */
  explained?: { kind: string; mm3?: number; maxDepth?: number; at?: number[]; why: string }[]
  /** The exported STEP read back by upstream: valid and closed (absent before the export, and in older journals). */
  stepOk?: boolean
  /** Solid parts in that STEP: one part is one body. */
  stepParts?: number
}

/** One exit criterion not reached: what, the value read, the limit. */
export interface Failed {
  criterion: 'bodies' | 'within' | 'deviation' | 'volume' | 'place' | 'step' | 'parts'
  value: number | null
  limit: number
}

/** What a job must reach to be `done`; anything short is `needs_review`. */
export interface Criteria {
  tolerance: number
  minWithinPct: number
  maxDeviation: number
  maxVolumeErrorPct: number
}

export interface Budgets {
  maxCorrectionIterations: number
  maxAgentTurns: number
  maxWallClockMin: number
  /** Tokens, cache reads counted at a tenth (as they are billed). */
  maxTokens: number
}

/** The deterministic reading of the scan the plan is made from. */
export interface FeatureGraph {
  size: { min: number[]; max: number[] }
  noise: number | null
  planes: { id: string; normal: number[]; offset: number; area: number; sigma: number; box: { min: number[]; max: number[] } }[]
  cylinders: { id: string; kind: 'hole' | 'boss'; radius: number; axis: number[]; point: number[]; from: number; to: number; sigma: number; area: number }[]
  /** of: the coaxial cylinders (absent in older journals). */
  axes: { id: string; dir: number[]; point: number[]; radii: number[]; of?: string[] }[]
  extrusions: { dir: number[]; depth: number; planes: string[] }[]
  /** twins: planes and cylinders that mirror each other across it; matchedPct: the share of their area that has a twin
   *  (a straddling face is its own), the plane's evidence. Both absent in older journals. */
  symmetries: { normal: number[]; offset: number; planes: string[]; twins?: [string, string][]; matchedPct?: number }[]
  patterns: { kind: 'circular' | 'linear'; of: string[]; count: number; detail: string }[]
  /** The curved surfaces that are no cylinder, the largest first (all four absent in older journals, and when none):
   *  a freeform with `along` is an extruded profile. */
  cones?: { id: string; apex: number[]; axis: number[]; halfAngleDeg: number; sigma: number; area: number }[]
  spheres?: { id: string; center: number[]; radius: number; sigma: number; area: number }[]
  tori?: { id: string; center: number[]; axis: number[]; radius: number; minor: number; sigma: number; area: number }[]
  freeforms?: { id: string; box: { min: number[]; max: number[] }; area: number; along?: number[] }[]
  notes: string[]
}

export type RegionType = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'freeform'
/** One region of the scan, in the scan's frame as analysed (jobs/<id>/regions.json). */
export interface ScanRegion {
  /** 1…, its value in regions.bin. */
  id: number
  type: RegionType
  sigma: number
  area: number
  box: { min: number[]; max: number[] }
  /** Upstream's region ids. */
  from: number[]
  /** plane: a point on it; cylinder: a point on the axis; cone: the apex; torus, sphere: the centre. */
  point?: number[]
  /** plane: its normal; cylinder, cone, torus: the axis. */
  axis?: number[]
  /** cylinder, sphere; torus: the major radius. */
  radius?: number
  /** torus. */
  minor?: number
  /** cone. */
  halfAngleDeg?: number
  /** freeform: the direction upstream says to extrude along. */
  along?: number[]
}

export interface PlanGroup {
  name: string
  features: { kind: string; purpose: string; basis?: string; values?: Record<string, unknown> }[]
}

export interface Plan {
  archetype: string
  groups: PlanGroup[]
  assumptions: string[]
}

/** Payload of each event type. */
export interface EventMap {
  /** The job exists and waits in the queue. */
  'job.created': { jobId: string; scan: string; units: string; source?: string; profile?: string }
  /** The tolerance profile the job is judged by, chosen by the person. */
  'job.profile_set': { profile: string; rid?: string }
  /** The model and billing the job takes, chosen by the person; null: the configured default. A running job switches at its agent's next safe point. */
  'job.agent_set': { model: string | null; auth: AuthMode | null; rid?: string }
  /** What the person who sent the scan says about it (what the part is, what is broken, what to do); empty clears it. */
  'job.brief_set': { text: string; rid?: string }
  /** regions: how many were written to the job's regions.json (absent: none, or an older journal). */
  'analysis.created': { graph: FeatureGraph; ms: number; regions?: number }
  /** study: what an agent wrote of the part after looking at the scan and measuring it, before anything was built. */
  'plan.created': { plan: Plan; by: string; usage?: Usage; ms: number; study?: string }
  /** The measurement sheet: section outlines, levels and draft Eitri read off the aligned scan, as every session is given them.
   *  pose: the alignment its numbers are in (p' = R p + t, R row by row). */
  'sheet.created': { sheet: string; ms: number; pose?: { r: number[]; t: number[] } }
  /** A budget ran out: the agent is told to hand over what it has. */
  'budget.exceeded': { what: 'turns' | 'tokens' | 'wall_clock' | 'corrections'; used: number; limit: number }
  /** A numeric correction made by the orchestrator without the LLM, kept or undone. */
  'correction.tried': { feature: string; how: string; before: Metrics; after: Metrics; kept: boolean }
  /** Back in the queue: re-queued by the person, or for a correction pass after notes on the result. */
  'job.queued': { reason: string; mode: RunMode }
  /** A job with a result, queued again (a correction pass) then cancelled before it ran: it is what it was before. */
  'job.unqueued': { reason: string }
  /** The person asked a running or paused job to start again from the scan: its run is stopped, then the job is
   *  queued afresh with these settings (left out: kept as they are; agentSet: model and auth were chosen). */
  'job.restart_requested': { profile?: string; model?: string | null; auth?: AuthMode | null; agentSet?: boolean; brief?: string }
  /** A run begins: from the scan, or (correction) from the last exported project and its feature history. */
  /** auth and model: what this run actually uses (absent in journals written before). */
  'job.started': { mode: RunMode; attempt: number; auth?: AuthMode; model?: string | null }
  /** A job picked up again after its process died, from its last saved project. */
  'job.recovered': { fromSnapshot: number | null; project: string | null }
  /** rid: the pilot window's request id, so a request is applied once even after a recovery. */
  'job.paused': { rid?: string }
  'job.resumed': { rid?: string }
  /** A resume asked while every parallel slot is taken: the job stays paused until one frees up. Its rid is not
   *  counted as applied (the resume itself is, when it happens), so a recovery still honours the request. */
  'job.resume_waiting': { rid?: string }
  /** A request from the pilot window that changed nothing (a pause of a job not running, a second stop…): its rid
   *  is counted as applied, so a recovery reading the inbox again does not apply it to a later state. */
  'request.ignored': { rid: string; type: string }
  /** A clean halt asked for: by the controls, or by a note of priority stop. */
  /** accepted: the person found the model good as it stands; the run validates and exports it, without corrections, and ends approved. */
  'job.stop_requested': { rid?: string; noteId?: string; accepted?: boolean }
  /** criteriaMet: the last validation's verdict, apart from the status: a job the person accepted is done whatever it says. */
  'job.finished': { status: 'done' | 'needs_review'; step: string; project: string; durationMs: number; reason?: string; criteriaMet?: boolean }
  'job.failed': { error: string; durationMs: number }
  /** The person looked at a result that needed review and found it good: the job is done. */
  'job.approved': { rid?: string }
  /** The person took an earlier snapshot as the job's result (the agent went past the good part): its STEP and project
   *  are the result now, and the snapshots after it, made before this, are gone (`dropped`, their folders deleted). */
  'job.result_chosen': { n: number; step: string; project: string; dropped?: number[]; rid?: string }
  'stage.started': { stage: Stage }
  'stage.finished': { stage: Stage; ok: boolean; info?: Record<string, unknown> }
  /** The agent's own text between tool calls: what it is doing and why. */
  'agent.message': { text: string }
  /** What the agent handed over with finish_job. */
  'agent.finished': {
    summary: string
    features: { name: string; support: Support; basis?: string }[]
    roundings: { what: string; measured: number; nominal: number; why: string }[]
    /** Excess places kept on purpose (a broken or unscanned part restored), in the part frame. */
    deliberate?: { at: number[]; why: string }[]
    /** Places left off the scan because the scan or the part is not the design there, in the part frame: said, not excused. */
    explained?: { at: number[]; why: string }[]
  }
  /** The running agent now works on this model and billing: the same conversation, carried on (switched at a safe point, or a new session). */
  'agent.switched': { model: string | null; auth: AuthMode }
  'agent.ended': { ok: boolean; exitCode: number | null; timedOut: boolean; summary: string; turns: number }
  'tool.called': { id: number; tool: string; args: unknown; by: 'agent' | 'orchestrator' }
  'tool.result': { id: number; tool: string; ok: boolean; ms: number; text: string; truncated: boolean; images: number }
  'snapshot.created': {
    n: number
    afterTool: string
    dir: string
    model: string | null
    /** The bodies as STEP, for the pilot window's CAD view (absent in older journals). */
    step?: string | null
    /** How long the STEP took to export, ms: the agent's next call waits behind it (absent in older journals). */
    stepMs?: number | null
    project: string | null
    features: unknown
    metrics: Metrics | null
    /** The alignment the app applied to the scan (p' = R p + t, R row-major):
     *  the scan file's coordinates moved into the model's frame. */
    scanPose: { r: number[]; t: number[] } | null
  }
  /** A snapshot's project deleted to save room (a newer one between checkpoints replaced it): it can no longer be the result. */
  'snapshot.project_dropped': { n: number }
  'validation.result': {
    metrics: Metrics
    met: boolean
    failed: Failed[]
    profile: string
    criteria: Criteria
    phase: 'checkpoint' | 'final'
    iteration: number
    /** Worst first: each feature's share of its faces' scan within tolerance (absent in journals written before it). */
    byFeature?: { name: string; withinPct: number }[]
  }
  'progress.reported': { stage?: Stage; message: string }
  'note.created': { noteId: string; text: string; priority: NotePriority; anchor: NoteAnchor }
  /** The person changed a note's priority before the agent read it (info ↔ correction). */
  'note.priority_set': { noteId: string; priority: NotePriority; rid?: string }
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
