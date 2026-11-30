// SPDX-License-Identifier: AGPL-3.0-only
// The agent's only MCP server: forwards the upstream tools it may use, journals
// every call and result, takes a snapshot after each call that may have changed
// the model, and adds Eitri's own tools. Calls are run one at a time, so the
// orchestrator's snapshot calls never interleave with the agent's.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Journal, JobState, NoteState } from './journal.ts'
import type { Stage, Support } from '../../shared/src/journal.ts'
import { agentTools, BODY_REVIEW_TOOL, captureSnapshot, FEATURE_LIST_TOOL, refusedInCall, changesModel, locateScanPoint, modelFeatureNames, type RawResult, type Upstream, type UpstreamTool } from './upstream-adapter/index.ts'

export const PROXY_SERVER_NAME = 'eitri'
/** Claude Code names an MCP server's tools mcp__<server>__<tool>; this allows them all. */
export const AGENT_TOOL_PATTERN = `mcp__${PROXY_SERVER_NAME}`

/** How much of a tool's answer the journal keeps; the agent always gets all of it. */
const JOURNAL_TEXT = 16_000
/** A snapshot saves the project at most this often, besides every checkpoint:
 *  a project holds the whole scan, so saving after every call is too heavy. */
const PROJECT_EVERY_MS = 60_000
/** A snapshot's STEP slower than this is made at checkpoints only from then on. */
const STEP_QUICK_MS = 5000

const STAGES: Stage[] = ['ingest', 'analyze', 'plan', 'build', 'validate', 'correct', 'export']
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
  close(): Promise<void>
}

export interface ProxyOptions {
  up: Upstream
  journal: Journal
  jobDir: string
  /** The job's live state, kept current from the journal by the caller. */
  live: JobState
  instructions?: string
  /** Called once a stop has been answered to the agent: end it. */
  onStop?: () => void
  /** The job's tolerance, mm: snapshots read the model at it. */
  tolerance?: () => number
  /** A budget run out, if any: the agent is told to hand over. */
  overBudget?: () => BudgetHit | null
  onBudget?: (hit: BudgetHit) => void
  /** At each checkpoint: the model against the exit criteria, for the agent and the journal. */
  onCheckpoint?: (snapshot: number) => Promise<unknown>
}

export interface BudgetHit {
  what: 'turns' | 'tokens' | 'wall_clock'
  used: number
  limit: number
}

/** Own tools an agent over budget may still call, to hand over cleanly. */
const WHILE_OVER_BUDGET = new Set(['finish_job', 'resolve_note', 'read_notes', 'log_open_question', 'report_progress'])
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
  let slowStep = false
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  const snapshot = async (afterTool: string, forceProject: boolean) => {
    const n = ++snapshotN
    const dir = join(o.jobDir, 'snapshots', String(n))
    mkdirSync(dir, { recursive: true })
    const saveProject = forceProject || Date.now() - lastProjectAt >= PROJECT_EVERY_MS
    // A STEP for the window's CAD view each time, while it is quick; once one is slow, at checkpoints only.
    const s = await captureSnapshot(up, dir, { saveProject, tolerance: o.tolerance?.(), step: forceProject || !slowStep })
    if (s.project) lastProjectAt = Date.now()
    if (s.stepMs !== null) slowStep = s.stepMs > STEP_QUICK_MS
    const { stepMs: _ms, ...rest } = s
    journal.append('snapshot.created', { n, afterTool, dir, ...rest })
    return s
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
        const s = await snapshot(`checkpoint${args.label ? `: ${args.label}` : ''}`, true)
        const exit = await o.onCheckpoint?.(snapshotN).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
        return text(JSON.stringify({ saved: Boolean(s.project), metrics: s.metrics, ...(exit ? { exitCriteria: exit } : {}) }))
      }
      case 'finish_job': {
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
        const deliberate = (Array.isArray(args.deliberate) ? args.deliberate : [])
          .filter((d: any) => Array.isArray(d?.at) && d.at.length === 3 && d.at.every(Number.isFinite) && typeof d.why === 'string' && d.why.trim())
          .slice(0, 20)
          .map((d: any) => ({ at: d.at.map(Number), why: d.why.trim().slice(0, 300) }))
        journal.append('agent.finished', { summary: String(args.summary ?? ''), features, roundings, ...(deliberate.length ? { deliberate } : {}) })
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
  let first = true
  let budgetSaid = false
  let refusedOverBudget = 0

  const handle = (tool: string, args: Record<string, unknown>) =>
    serial(async (): Promise<RawResult> => {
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
      const hit = o.overBudget?.()
      if (hit && !OWN_TOOLS.some((t) => t.name === tool && WHILE_OVER_BUDGET.has(t.name))) {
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
      const id = ++toolId
      const started = Date.now()
      journal.append('tool.called', { id, tool, args, by: 'agent' })
      let result: RawResult
      const isOwn = OWN_TOOLS.some((t) => t.name === tool)
      const refused = isOwn ? [] : refusedInCall(tool, args, o.jobDir)
      try {
        if (refused.length) result = text(`Not available in Eitri: ${refused.join('; ')}. Eitri opens the scan and writes every file itself; nothing was run.`, true)
        else result = isOwn ? await own(tool, args) : await up.raw(tool, args)
      } catch (e) {
        result = text(`Eitri could not run ${tool}: ${e instanceof Error ? e.message : String(e)}`, true)
      }
      const t = result.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
      journal.append('tool.result', {
        id,
        tool,
        ok: !result.isError,
        ms: Date.now() - started,
        text: t.slice(0, JOURNAL_TEXT),
        truncated: t.length > JOURNAL_TEXT,
        images: result.content.filter((c) => c.type === 'image').length,
      })
      const changed = !isOwn && !refused.length && !result.isError && changesModel(tool, args, byName)
      if (changed) {
        await snapshot(tool, false).catch((e) => journal.append('progress.reported', { message: `snapshot failed: ${e instanceof Error ? e.message : e}` }))
      }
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
    const server = new Server({ name: PROXY_SERVER_NAME, version: '0.1.0' }, { capabilities: { tools: {} }, instructions: o.instructions })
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
    newSession: () => {
      first = true
      finishChecked = false
    },
    mcpConfig: () => ({ mcpServers: { [PROXY_SERVER_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }),
    close: async () => {
      await queue
      await new Promise<void>((done) => http.close(() => done()))
    },
  }
}
