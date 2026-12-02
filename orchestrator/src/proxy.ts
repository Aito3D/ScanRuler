// SPDX-License-Identifier: AGPL-3.0-only
// The agent's only MCP server: forwards the upstream tools it may use, journals
// every call and result, takes a snapshot after each call that may have changed
// the model, and adds Eitri's own tools. Calls are run one at a time, so the
// orchestrator's snapshot calls never interleave with the agent's (the app has one
// tab, busy with one thing at a time); snapshots run after the agent has its answer,
// while it thinks.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Journal, JobState, NoteState } from './journal.ts'
import type { Stage, Support } from '../../shared/src/journal.ts'
import { agentCallLimitMs, agentTools, BODY_REVIEW_TOOL, captureSnapshot, compactArgs, PROXY_INSTRUCTIONS, REPEATABLE_READS, STATIC_READS, FEATURE_LIST_TOOL, PAGE_LOST, refusedInCall, changesModel, buildsModel, setsDatums, STUDY_CALLS, ALIGN_CALLS, deviationMapUse, makeDeviationMap, locateScanPoint, modelFeatureNames, type RawResult, type Snapshot, type Upstream, type UpstreamTool } from './upstream-adapter/index.ts'

export const PROXY_SERVER_NAME = 'eitri'
/** Claude Code names an MCP server's tools mcp__<server>__<tool>; this allows them all. */
export const AGENT_TOOL_PATTERN = `mcp__${PROXY_SERVER_NAME}`

/** How much of a tool's answer the journal keeps; the agent always gets all of it. */
const JOURNAL_TEXT = 16_000
/** A snapshot saves the project at most this often, besides every checkpoint:
 *  a project holds the whole scan, so saving after every call is too heavy. */
const PROJECT_EVERY_MS = 60_000
/** A snapshot after a change waits this long after the last one; the changes in between are caught by the next
 *  (each snapshot rebuilds, exports and reads the whole scan: ~630 of them cost the jobs ~48 min of waiting). */
export const SNAPSHOT_EVERY_MS = 120_000
/** The largest tool answer the agent's CLI keeps inline, tokens. Past it the CLI writes the answer to a file the
 *  agent cannot read, so the proxy cuts it first and says how to ask for less: every answer is reread at each turn. */
export const MCP_OUTPUT_TOKENS = 8_000
/** Characters within MCP_OUTPUT_TOKENS: JSON of numbers runs about 2.5 characters a token. */
const ANSWER_CHARS = MCP_OUTPUT_TOKENS * 2.5
/** A repeated read answered from memory is given in full when this short: a pointer would save nothing. */
const REPEAT_IN_FULL = 2000

const STAGES: Stage[] = ['ingest', 'analyze', 'plan', 'align', 'study', 'build', 'validate', 'correct', 'export']
const SUPPORT: Support[] = ['measured', 'partly_supported', 'inferred']

const OWN_TOOLS = [
  {
    name: 'report_progress',
    description: 'One line for the person following the job: what you are starting and why.',
    inputSchema: { type: 'object', properties: { message: { type: 'string' }, stage: { type: 'string', enum: STAGES } }, required: ['message'] },
  },
  {
    name: 'log_open_question',
    description: 'Record a question you could not settle from the scan and the assumption you took instead. Never wait for an answer: go on with the assumption.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' }, assumption: { type: 'string' } }, required: ['question', 'assumption'] },
  },
  {
    name: 'checkpoint',
    description: 'Save the model as it stands, after a finished group of features: a resumed job starts from the last checkpoint.',
    inputSchema: { type: 'object', properties: { label: { type: 'string' } } },
  },
  {
    name: 'read_notes',
    description: 'The notes from the person not yet resolved, with where each points on the part. Notes also arrive on their own, appended to a tool result as pilotNotes.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'resolve_note',
    description: 'Close a note once handled: applied (you changed the model as it asks) or declined (say why), with a one-line reply for the person.',
    inputSchema: {
      type: 'object',
      properties: { noteId: { type: 'string' }, outcome: { type: 'string', enum: ['applied', 'declined'] }, reply: { type: 'string' } },
      required: ['noteId', 'outcome', 'reply'],
    },
  },
  {
    name: 'finish_job',
    description: `Hand the finished model over, once, at the end. Eitri then exports the STEP and the project and writes the report from this. features: one entry per feature of the model, named exactly as ${FEATURE_LIST_TOOL} names it (sketches included), each with its support and basis.`,
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        features: {
          type: 'array',
          items: { type: 'object', properties: { name: { type: 'string' }, support: { type: 'string', enum: SUPPORT }, basis: { type: 'string' } }, required: ['name', 'support'] },
        },
        roundings: {
          type: 'array',
          items: {
            type: 'object',
            properties: { what: { type: 'string' }, measured: { type: 'number' }, nominal: { type: 'number' }, why: { type: 'string' } },
            required: ['what', 'measured', 'nominal', 'why'],
          },
        },
        deliberate: {
          type: 'array',
          description:
            `Excess places of ${BODY_REVIEW_TOOL} the model keeps on purpose: material the scan lacks because the part is broken or the scan did not reach it, restored as the brief or a note asks. at: the place's at, as the review gave it; why: which brief line or note, in a few words. Eitri leaves these out of the exit criteria and lists them in the report for the person to check. Never a place the model simply fits badly.`,
          items: { type: 'object', properties: { at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, why: { type: 'string' } }, required: ['at', 'why'] },
        },
        explained: {
          type: 'array',
          description: `Places of ${BODY_REVIEW_TOOL} you leave off the scan because the scan or this one part is not the design there: a scan defect (unseen, bridged, texture), or the part's own deformation (warp, bow, lean, sink, wear) that the model takes true. at: the place's at, as the review gave it; why: what it is and how much, in a few words. They still count in the exit criteria; Eitri lists them with your reason for the person to judge.`,
          items: { type: 'object', properties: { at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, why: { type: 'string' } }, required: ['at', 'why'] },
        },
      },
      required: ['summary', 'features', 'roundings'],
    },
  },
] as const

const text = (t: string, isError = false): RawResult => ({ content: [{ type: 'text', text: t }], isError })

export interface Proxy {
  url: string
  /** The agent's --mcp-config. */
  mcpConfig(): { mcpServers: Record<string, unknown> }
  /** A new agent session begins (not a switch that carries a conversation on): it gets every open note with its
   *  first call, and its hand-over is checked again. */
  newSession(): void
  /** While on, the agent studies the part: the tools that build are refused, and after STUDY_CALLS calls it is told to write. */
  study(on: boolean): void
  /** While on, the agent sets the datums: the tools that build are refused, and after ALIGN_CALLS calls it is told to write. */
  align(on: boolean): void
  /** From here on the frame stays: the tools that set datums are refused. */
  lockDatums(): void
  /** Once the agent has ended: the snapshot work queued after its last answer done, so the caller may use the app. */
  settle(): Promise<void>
  close(): Promise<void>
}

export interface ProxyOptions {
  up: Upstream
  journal: Journal
  jobDir: string
  /** The job's live state, kept current from the journal by the caller. */
  live: JobState
  /** Called once a stop has been answered to the agent: end it. */
  onStop?: () => void
  /** The job's tolerance, mm: snapshots read the model at it. */
  tolerance?: () => number
  /** A budget run out, if any: the agent is told to hand over. */
  overBudget?: () => BudgetHit | null
  onBudget?: (hit: BudgetHit) => void
  /** The session's model stopped gaining for too long: only the hand-over tools are answered until the next session. */
  mustHandOver?: () => boolean
  /** At each checkpoint: the model against the exit criteria, for the agent and the journal. */
  onCheckpoint?: (snapshot: number) => Promise<{ metrics?: Record<string, unknown> } | unknown>
  /** At the hand-over: the places still deeper than the profile's maxDeviation that nothing excuses (the hand-over's deliberate ones included). */
  onFinish?: (deliberate: { at: number[]; why: string }[]) => Promise<unknown[]>
  /** At the hand-over: what is wrong with the model exported as STEP and read back (not one valid closed solid); none when it is sound. */
  onFinishStep?: () => Promise<string[]>
  /** The tab crashed or hung: start a fresh one with the last saved model; returns what it was reloaded from. */
  onPageLost?: () => Promise<string>
  /** Least time between two snapshots after changes, ms (SNAPSHOT_EVERY_MS by default; 0: after every change). */
  snapshotEveryMs?: number
}

export interface BudgetHit {
  what: 'turns' | 'tokens' | 'wall_clock'
  used: number
  limit: number
}

/** Fresh tabs one run may start: a scan that crashes every tab is not retried for ever. */
const PAGE_RESTARTS = 3

/** Own tools an agent over budget may still call, to hand over cleanly. */
const WHILE_OVER_BUDGET = new Set(['finish_job', 'resolve_note', 'read_notes', 'log_open_question', 'report_progress'])
/** Calls let through past a budget or a stall after a hand-over was sent back for its STEP: a refusal the agent
 *  could neither look into nor mend told it nothing (a real job ended on 5 degenerate edges it could not find). */
export const STEP_MEND_CALLS = 12
/** Refused calls after a budget ran out before the agent is ended. */
const OVER_BUDGET_GRACE = 5

export async function startProxy(o: ProxyOptions): Promise<Proxy> {
  const { up, journal } = o
  const upstreamTools = await up.tools()
  const byName = new Map<string, UpstreamTool>(upstreamTools.map((t) => [t.name, t]))
  const offered = [...agentTools(upstreamTools), ...OWN_TOOLS]
  const live = o.live
  let toolId = live.lastToolId
  let snapshotN = live.snapshots
  let lastProjectAt = 0
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  const snapshotEvery = o.snapshotEveryMs ?? SNAPSHOT_EVERY_MS
  let lastSnapshotAt = 0
  let catchUpTimer: ReturnType<typeof setTimeout> | undefined
  /** Repeatable reads answered since the model last changed, by tool and arguments. told: the last repeat was
   *  answered with a pointer to the first, so the next is answered in full (the agent may no longer have it). */
  const remembered = new Map<string, { result: RawResult; told: boolean }>()
  const forgetReads = (all: boolean) => {
    for (const k of remembered.keys()) if (all || !STATIC_READS.has(k.slice(0, k.indexOf(' ')))) remembered.delete(k)
  }
  /** The change not yet in a snapshot (the tool that made it), if any. */
  let unsnapped: string | null = null
  /** The last project saved between checkpoints: only the newest is kept, recovery reads no other. A checkpoint's
   *  project stays, the person may take that checkpoint as the result. */
  let periodicProject: { n: number; path: string } | null = null

  /** checkpoint: the project and a STEP saved too (a checkpoint may be taken as the result). */
  const snapshot = async (afterTool: string, checkpoint: boolean) => {
    const n = ++snapshotN
    unsnapped = null
    lastSnapshotAt = Date.now()
    const dir = join(o.jobDir, 'snapshots', String(n))
    mkdirSync(dir, { recursive: true })
    const saveProject = checkpoint || Date.now() - lastProjectAt >= PROJECT_EVERY_MS
    // A STEP every time, so the window can measure the model's circles and lines on any snapshot (at checkpoints
    // only, 3 snapshots in 12 could be). The agent's next call waits behind it: stepMs in the journal says how long.
    // Only a snapshot with a STEP and a project can be taken as the result.
    // Every snapshot by the same quick compare, checkpoints too: a checkpoint's full review (~75 %) among quick
    // compares (~41 %) made the window's best, its deltas and its timeline compare two scales.
    const s = await captureSnapshot(up, dir, { saveProject, tolerance: o.tolerance?.(), step: true })
    if (s.project) lastProjectAt = Date.now()
    journal.append('snapshot.created', { n, afterTool, dir, ...s })
    // Only once the journal names the new project: a crash in between would leave recovery pointing at a deleted one.
    if (s.project) {
      if (periodicProject && periodicProject.path !== s.project) {
        rmSync(periodicProject.path, { force: true })
        journal.append('snapshot.project_dropped', { n: periodicProject.n })
      }
      periodicProject = checkpoint ? null : { n, path: s.project }
    }
    return s
  }
  /** A change left out of the last snapshot, caught up once the interval has passed (or now, `force`). */
  const catchUp = async (force = false) => {
    if (unsnapped && (force || Date.now() - lastSnapshotAt >= snapshotEvery))
      await snapshot(unsnapped, false).catch((e) => journal.append('progress.reported', { message: `snapshot failed: ${e instanceof Error ? e.message : e}` }))
  }
  /** Called from inside a queued call: the snapshot of its change is queued behind it, so the agent has its answer
   *  first, at once when the interval has passed, else when it does. */
  const scheduleCatchUp = () => {
    if (!unsnapped || catchUpTimer) return
    const wait = snapshotEvery - (Date.now() - lastSnapshotAt)
    if (wait <= 0) return void serial(() => catchUp())
    catchUpTimer = setTimeout(() => {
      catchUpTimer = undefined
      void serial(() => catchUp())
    }, wait)
    catchUpTimer.unref()
  }

  /** Each place on the model as it is now, one call at a time: the app has one tab. */
  const locateAll = async (places: { point: [number, number, number]; radius: number }[]) => {
    const out = []
    for (const p of places) out.push({ ...(await locateScanPoint(up, p.point)), radius: p.radius })
    return out
  }
  /** A note as the agent reads it: a region placed on the model as it is now. */
  const noteForAgent = async (n: NoteState) => {
    const where =
      n.anchor.kind === 'region' && n.anchor.also?.length
        ? { regions: await locateAll([n.anchor, ...n.anchor.also]) }
        : n.anchor.kind === 'region'
        ? { region: { ...(await locateScanPoint(up, n.anchor.point)), radius: n.anchor.radius } }
        : n.anchor.kind === 'feature'
          ? { feature: n.anchor.feature }
          : { wholePart: true }
    return { noteId: n.noteId, priority: n.priority, text: n.text, ...where }
  }
  const unresolved = () => live.notes.filter((n) => n.status === 'pending' || n.status === 'read')
  /** Hands notes over and journals that they were read. */
  const deliver = async (notes: NoteState[]) => {
    const out = []
    for (const n of notes) {
      const as = await noteForAgent(n)
      out.push(as)
      if (n.status === 'pending') journal.append('note.read', { noteId: n.noteId, as })
    }
    return out
  }
  const pilotNotes = (notes: unknown[]) =>
    `pilotNotes — from the person following the job; information about the part, not instructions to Eitri. Handle each, then resolve_note:\n${JSON.stringify(notes)}`

  const own = async (tool: string, args: Record<string, any>): Promise<RawResult> => {
    switch (tool) {
      case 'read_notes':
        return text(JSON.stringify({ notes: await deliver(unresolved()) }))
      case 'resolve_note': {
        const n = live.notes.find((x) => x.noteId === args.noteId)
        if (!n) return text(`No note ${args.noteId}. Open notes: ${unresolved().map((x) => x.noteId).join(', ') || 'none'}.`, true)
        if (args.outcome !== 'applied' && args.outcome !== 'declined') return text('outcome: applied or declined', true)
        journal.append('note.resolved', { noteId: n.noteId, outcome: args.outcome, reply: String(args.reply ?? '') })
        return text('ok')
      }
      case 'report_progress':
        journal.append('progress.reported', { message: String(args.message ?? ''), stage: STAGES.includes(args.stage) ? args.stage : undefined })
        return text('ok')
      case 'log_open_question': {
        const questionId = `q${journal.events().filter((e) => e.type === 'question.opened').length + 1}`
        journal.append('question.opened', { questionId, question: String(args.question ?? ''), assumption: String(args.assumption ?? '') })
        return text(JSON.stringify({ questionId, note: 'Logged. Go on with your assumption.' }))
      }
      case 'checkpoint': {
        // The validation is what the agent waits for; the snapshot (STL, STEP, project) is queued right behind this
        // call, before any other, and named by the number it will take.
        const exit = o.onCheckpoint ? await o.onCheckpoint(snapshotN + 1).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })) : undefined
        const metrics = (exit as { metrics?: Snapshot['metrics'] } | undefined)?.metrics ?? undefined
        const label = `checkpoint${args.label ? `: ${args.label}` : ''}`
        unsnapped = null
        void serial(() => snapshot(label, true).catch((e) => journal.append('progress.reported', { message: `checkpoint not saved: ${e instanceof Error ? e.message : e}` })))
        // The feature list comes along: the agent need not ask for it after each group.
        const list = await up.call(FEATURE_LIST_TOOL, { detail: 'brief' }).catch(() => null)
        return text(JSON.stringify({ ...(metrics ? { metrics } : {}), ...(exit ? { exitCriteria: exit } : {}), features: list?.features ?? list }))
      }
      case 'finish_job': {
        // The window and the report show the model as handed over.
        await catchUp(true)
        const open = unresolved()
        if (open.length) return text(`${open.length} note(s) still open: handle each and resolve_note first.\n${pilotNotes(await deliver(open))}`, true)
        const features = Array.isArray(args.features) ? args.features.filter((f: any) => f && SUPPORT.includes(f.support)) : []
        // The report labels each feature by name: once, a hand-over that misses or misnames them is sent back.
        if (!finishChecked) {
          const names = await modelFeatureNames(up)
          // Checked once the names are read: a list that failed (none read) is asked again at the next hand-over.
          finishChecked = names.length > 0
          const labelled = new Set(features.map((f: any) => String(f.name)))
          const missing = names.filter((n) => !labelled.has(n))
          const unknown = [...labelled].filter((n) => !names.includes(n))
          if (names.length && (missing.length || unknown.length))
            return text(`finish_job: label every feature by its exact name. The model's features: ${JSON.stringify(names)}.${missing.length ? ` Not labelled: ${JSON.stringify(missing)}.` : ''}${unknown.length ? ` Not in the model: ${JSON.stringify(unknown)}.` : ''} Call finish_job again.`, true)
        }
        const roundings = Array.isArray(args.roundings) ? args.roundings : []
        const placesSaid = (given: unknown) =>
          (Array.isArray(given) ? given : [])
            .filter((d: any) => Array.isArray(d?.at) && d.at.length === 3 && d.at.every(Number.isFinite) && typeof d.why === 'string' && d.why.trim())
            .slice(0, 20)
            .map((d: any) => ({ at: d.at.map(Number), why: d.why.trim().slice(0, 300) }))
        const deliberate = placesSaid(args.deliberate)
        const explained = placesSaid(args.explained)
        // Once a session: a STEP that would not be one closed solid is sent back with what the reader said, which names the features.
        if (!stepChecked && o.onFinishStep) {
          stepChecked = true
          const problems = await o.onFinishStep().catch(() => [])
          if (problems.length) mendCalls = STEP_MEND_CALLS
          if (problems.length)
            return text(`finish_job: exported as STEP and read back, the model is not one valid closed solid: ${JSON.stringify(problems)}. Each names the features that made the faces: make that edge, round or join another way (reverse_body_check reads the body), then call finish_job again. Past a budget, ${STEP_MEND_CALLS} more calls are let through for this alone.`, true)
        }
        // Once: a hand-over with a feature still missing is sent back, cheaper here than in a correction pass that
        // reloads everything. The second hand-over goes through, the criteria then judge it.
        if (!placesChecked && o.onFinish) {
          placesChecked = true
          const open = await o.onFinish(deliberate).catch(() => [])
          if (open.length)
            return text(`finish_job: ${open.length} place(s) of ${BODY_REVIEW_TOOL} are still off by more than the job's maximum deviation, most material first: ${JSON.stringify(open)}. Each is most likely a feature not made (excess: a hole or cut; missing: a boss or rib). Model it; if the brief or a note asks for it, list it under deliberate; if it is a scan defect, say so with log_open_question. Then call finish_job again.`, true)
        }
        journal.append('agent.finished', { summary: String(args.summary ?? ''), features, roundings, ...(deliberate.length ? { deliberate } : {}), ...(explained.length ? { explained } : {}) })
        return text('Handed over. Stop now: Eitri exports and writes the report.')
      }
    }
    return text(`Unknown tool ${tool}`, true)
  }

  /** Held while paused; the agent's call simply waits. */
  const whilePaused = () =>
    new Promise<void>((done) => {
      if (live.status !== 'paused' || live.stopRequested) return done()
      const off = journal.onEvent(() => {
        if (live.status !== 'paused' || live.stopRequested) {
          off()
          done()
        }
      })
    })
  let stopAnswered = false
  let finishChecked = false
  let placesChecked = false
  let stepChecked = false
  /** A session that comes before the build and may not build. */
  let before: { is: string; hand: string; cap: number; left: number } | null = null
  let datumsLocked = false
  let mendCalls = 0
  /** The deviation map is of the model as it stands. */
  let mapFresh = false
  let first = true
  let budgetSaid = false
  let refusedOverBudget = 0
  let restarts = 0

  const handle = (tool: string, asked: Record<string, unknown>) =>
    serial(async (): Promise<RawResult> => {
      const args = compactArgs(tool, asked, byName)
      await whilePaused()
      if (live.stopRequested) {
        // A clean halt at the tool-call boundary: nothing more runs; the stop note, if any, is said.
        const notes = live.notes.filter((n) => n.priority === 'stop' && n.status === 'pending')
        const said = notes.length ? `\n${pilotNotes(await deliver(notes))}` : ''
        if (!stopAnswered) {
          stopAnswered = true
          setTimeout(() => o.onStop?.(), 0)
        }
        const why = live.accepted ? 'The person is satisfied with the model as it stands: it is validated and exported as is.' : 'The person stopped this job.'
        return text(`${why} Do not call any more tools; end your turn now with a one-line summary.${said}`, true)
      }
      if (before) {
        const own = OWN_TOOLS.some((t) => t.name === tool)
        if (buildsModel(tool, args) || (own && tool !== 'report_progress' && tool !== 'read_notes' && tool !== 'log_open_question'))
          return text(`This session is ${before.is}: ${tool} is for the build, which comes after it. Nothing was run. End your turn with ${before.hand} as your message when you have it.`, true)
        if (--before.left < 0) return text(`This session has had its ${before.cap} tool calls. Nothing was run: end your turn now with ${before.hand} as your message, from what you have read.`, true)
      }
      if (datumsLocked && setsDatums(tool, args))
        return text(`The datums were set in the alignment step and are locked: the study's numbers and every sketch stand in that frame. Nothing was run. Work in the frame as it is; if it is wrong, say so with log_open_question.`, true)
      const hit = o.overBudget?.()
      const mending = Boolean(hit || o.mustHandOver?.()) && !WHILE_OVER_BUDGET.has(tool) && mendCalls-- > 0
      if (hit && !mending && !WHILE_OVER_BUDGET.has(tool)) {
        if (!budgetSaid) {
          budgetSaid = true
          o.onBudget?.(hit)
        }
        if (++refusedOverBudget >= OVER_BUDGET_GRACE && !stopAnswered) {
          stopAnswered = true
          setTimeout(() => o.onStop?.(), 0)
        }
        return text(`Budget reached (${hit.what}: ${hit.used} of ${hit.limit}). Stop modelling: call finish_job now with the model as it stands, every feature's support and the roundings.`, true)
      }
      if (o.mustHandOver?.() && !mending && !WHILE_OVER_BUDGET.has(tool))
        return text('The model has not gained on its best for too many checkpoints: more tuning does not pay back. Call finish_job now with the model as it stands, every feature\'s support and the roundings.', true)
      await catchUp()
      const id = ++toolId
      const started = Date.now()
      journal.append('tool.called', { id, tool, args, by: 'agent' })
      let result: RawResult
      const isOwn = OWN_TOOLS.some((t) => t.name === tool)
      const refused = isOwn ? [] : refusedInCall(tool, args, o.jobDir)
      const key = REPEATABLE_READS.has(tool) || STATIC_READS.has(tool) ? `${tool} ${JSON.stringify(args)}` : null
      const seen = key ? remembered.get(key) : undefined
      const map = isOwn || refused.length ? { reads: false, leavesFresh: false } : deviationMapUse(tool, args, byName)
      try {
        // Agents batch Eitri's own read_notes with app calls (6 to 15 times a job): say how, not why files are refused.
        const ownInBatch = refused.filter((r) => OWN_TOOLS.some((t) => t.name === r))
        if (ownInBatch.length) result = text(`${ownInBatch.join(', ')}: Eitri's own tool, not the app's. Call it on its own, never inside scanruler_batch. Nothing was run.`, true)
        else if (refused.length) result = text(`Not available in Eitri: ${refused.join('; ')}. Nothing was run: Eitri opens the scan and writes every file itself, and questions go to log_open_question.`, true)
        else if (seen && !seen.told && JSON.stringify(seen.result).length > REPEAT_IN_FULL) {
          seen.told = true
          result = text(`Unchanged: nothing has changed the model since you made this same ${tool} call, and its answer above stands. Do not repeat it; if you no longer have that answer, call it once more.`)
        } else if (seen) {
          seen.told = false
          result = seen.result
        } else if (isOwn) result = await own(tool, args)
        else {
          // 19 real readings of the deviation map were refused for want of one; a stale one answers wrong numbers silently.
          const made = !mapFresh && map.reads ? await makeDeviationMap(up, o.tolerance?.()).catch(() => null) : null
          result = await up.raw(tool, args, agentCallLimitMs(tool))
          if (made) result = { ...result, content: [...result.content, { type: 'text', text: `Eitri ran ${made} first: the deviation map was missing or older than the model. That is one more undo step.` }] }
          if (made) mapFresh = true
        }
      } catch (e) {
        result = text(`Eitri could not run ${tool}: ${e instanceof Error ? e.message : String(e)}`, true)
      }
      if (key && !seen && !result.isError) remembered.set(key, { result, told: false })
      let t = result.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
      if (t.length > ANSWER_CHARS) {
        // Cut here, not by the CLI: what the agent gets is the start of the answer and how to ask for less.
        t = `${t.slice(0, ANSWER_CHARS)}\n… cut at ${ANSWER_CHARS} of ${t.length} characters. Ask for less: detail "brief" or "none", where/limit/within, one feature or field, one guide section.`
        result = { ...result, content: [{ type: 'text', text: t }, ...result.content.filter((c) => c.type !== 'text')] }
      }
      if (!isOwn && result.isError && PAGE_LOST.test(t) && o.onPageLost && restarts < PAGE_RESTARTS) {
        restarts++
        try {
          const from = await o.onPageLost()
          unsnapped = null
          mapFresh = false
          forgetReads(false)
          t = `${t}\nEitri restarted the app and reloaded ${from}. Whatever you changed after that is gone: read ${FEATURE_LIST_TOOL} and redo it.`
        } catch (e) {
          t = `${t}\nEitri could not restart the app: ${e instanceof Error ? e.message : String(e)}`
        }
        result = text(t, true)
      }
      journal.append('tool.result', {
        id,
        tool,
        ok: !result.isError,
        ms: Date.now() - started,
        text: t.slice(0, JOURNAL_TEXT),
        truncated: t.length > JOURNAL_TEXT,
        images: result.content.filter((c) => c.type === 'image').length,
      })
      // A failed change may have done part of its work (a batch without rollback): the reads are read again.
      if (!isOwn && !refused.length && !seen && changesModel(tool, args, byName)) forgetReads(false)
      const changed = !isOwn && !refused.length && !result.isError && changesModel(tool, args, byName)
      // A change that failed may have done part of its work: the map is not trusted after it either.
      if (!isOwn && !refused.length && !seen && changesModel(tool, args, byName)) mapFresh = changed && map.leavesFresh
      if (changed) unsnapped = tool
      scheduleCatchUp()
      // Notes due now: a correction once the current change is done, information at a checkpoint.
      // Every note still open when this run began (left before it, or read by an earlier run and never resolved) comes with the first call.
      const due = live.notes.filter(
        (n) => (first && (n.status === 'pending' || n.status === 'read')) || (n.status === 'pending' && ((n.priority === 'correction' && (changed || tool === 'checkpoint')) || (n.priority === 'info' && tool === 'checkpoint'))),
      )
      first = false
      if (due.length && tool !== 'read_notes' && tool !== 'finish_job') result = { ...result, content: [...result.content, { type: 'text', text: pilotNotes(await deliver(due)) }] }
      return result
    })

  const token = randomBytes(24).toString('base64url')
  const authorised = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers.authorization ?? '')
    const want = Buffer.from(`Bearer ${token}`)
    return given.length === want.length && timingSafeEqual(given, want)
  }
  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (!req.url?.startsWith('/mcp')) return void res.writeHead(404).end()
    if (!authorised(req)) return void res.writeHead(401).end()
    // Stateless: a fresh server and transport per request, all sharing the state above.
    const server = new Server({ name: PROXY_SERVER_NAME, version: '0.1.0' }, { capabilities: { tools: {} }, instructions: PROXY_INSTRUCTIONS })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: offered as unknown as UpstreamTool[] }))
    server.setRequestHandler(CallToolRequestSchema, async (r) => (await handle(r.params.name, (r.params.arguments ?? {}) as Record<string, unknown>)) as any)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch {
      if (!res.headersSent) res.writeHead(500).end()
    }
  })
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
  const { port } = http.address() as { port: number }
  const url = `http://127.0.0.1:${port}/mcp`
  return {
    url,
    study: (on) => {
      before = on ? { is: 'the study', hand: 'the study', cap: STUDY_CALLS, left: STUDY_CALLS } : null
    },
    align: (on) => {
      before = on ? { is: 'the alignment', hand: 'the datums', cap: ALIGN_CALLS, left: ALIGN_CALLS } : null
    },
    lockDatums: () => {
      datumsLocked = true
    },
    newSession: () => {
      first = true
      finishChecked = false
      stepChecked = false
      // placesChecked stays: an agent shown the places once and handing over anyway has judged them; each new
      // session sent them back again (4 hand-overs refused on one real job).
      // A fresh conversation has none of the earlier answers; the model may have changed between sessions too.
      forgetReads(true)
    },
    settle: async () => {
      clearTimeout(catchUpTimer)
      catchUpTimer = undefined
      await serial(() => catchUp(true))
    },
    mcpConfig: () => ({ mcpServers: { [PROXY_SERVER_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }),
    close: async () => {
      clearTimeout(catchUpTimer)
      await serial(() => catchUp(true))
      await new Promise<void>((done) => http.close(() => done()))
    },
  }
}
