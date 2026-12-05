// SPDX-License-Identifier: AGPL-3.0-only
// Serves the pilot window: the built pilot app, the jobs and their files, and
// each job's journal live over a WebSocket. It only reads what the job writes
// (the journal, the snapshots), tailing the journal file, so a person orbiting
// or scrubbing never touches the running job. Heavy work (the scan mesh, the
// deviation maps) is cached on disk and the deviation runs in a worker thread.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { closeSync, createReadStream, createWriteStream, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { limiter, made, runningMeshTasks } from './mesh-worker.ts'
import { WebSocketServer, type WebSocket } from 'ws'
import { cachedDerived, cachedEvents, JOB_ID, jobState, type JournalEvent } from './journal.ts'
import { keptSnapshots } from '../../shared/src/jobState.ts'
import { fitBand } from './core/regions.ts'
import { appendRequest, completeLines, NOTE_TEXT_MAX, parseRequest } from './inbox.ts'
import { SCAN_EXTENSIONS } from './queue.ts'
import type { Pricing, Settings } from './config.ts'
import type { BriefDraft } from './intake.ts'
import { parseAssistRequest, type AssistDraft, type AssistRequest } from './assist.ts'
import { creditsLeft, journalSpend, readBilling, writeBilling } from './billing.ts'

const PILOT_DIST = fileURLToPath(new URL('../../pilot/dist/', import.meta.url))
const TAIL_MS = 300
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm' }
const BODY_MAX = 64 * 1024
/** A note's assistant request carries the view as a picture. */
const ASSIST_BODY_MAX = 8 * 1024 * 1024
/** A scan sent from the window; real scans run to a few hundred megabytes. */
const UPLOAD_MAX = 2 * 1024 ** 3

/** Writes an upload to `target` whole or not at all; the reason it was refused, or null. */
async function receiveScan(req: IncomingMessage, target: string): Promise<string | null> {
  const partial = join(dirname(target), `.${basename(target)}.part`)
  let size = 0
  try {
    await pipeline(
      req,
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const c of chunks) {
          size += c.length
          if (size > UPLOAD_MAX) throw new Error('scan too large')
          yield c
        }
      },
      createWriteStream(partial),
    )
    if (!size) throw new Error('empty scan')
    renameSync(partial, target)
    return null
  } catch (e) {
    // A cut or refused upload leaves nothing behind, not even the name it reserved.
    rmSync(partial, { force: true })
    rmSync(target, { force: true })
    return e instanceof Error ? e.message : String(e)
  }
}

export interface AgentInfo {
  models: { id: string; label: string }[]
  defaultModel: string | null
  defaultAuth: 'subscription' | 'api_key'
  apiKey: boolean
  onCreditExhausted: 'pause_queue' | 'fallback_subscription'
}

export interface PilotServer {
  url: string
  close(): Promise<void>
}

export interface JobSummary {
  jobId: string
  scan: string | null
  status: string
  stage: string | null
  snapshots: number
  created: string | null
  /** Place in the queue, 0 runs next; null when not queued. */
  position: number | null
  /** Queued, but put on hold by the person: skipped until released. */
  held: boolean
  mode: string
  attempts: number
  endReason: string | null
  withinPct: number | null
  tolerance: number | null
  turns: number
  tokens: number
  /** The last final validation against the exit criteria: met, not met, or not judged yet. */
  criteriaMet: boolean | null
  profile: string | null
  runStarted: string | null
  runEnded: string | null
  /** The run's model and billing, else those chosen for the next run; null: the default. */
  model: string | null
  auth: 'subscription' | 'api_key' | null
  /** What the runs cost, as the claude CLI reckons it (an API equivalent when on the subscription). */
  costUsd: number | null
  /** What the person asked of a live run that it is still carrying out: a stop, an acceptance, or a resume waiting for a slot. */
  control: 'stopping' | 'accepted' | 'waiting' | null
}

/** What the window may ask of the queue, when `eitri serve` runs it. */
export interface QueueControl {
  order(): string[]
  move(jobId: string, to: number): void
  cancel(jobId: string): void
  requeue(jobId: string, mode?: 'fresh' | 'correction', reason?: string): void
  /** From the scan, from scratch; a running or paused job is stopped first. */
  restart(jobId: string, settings?: { profile?: string; model?: string | null; auth?: 'subscription' | 'api_key' | null; agentSet?: boolean; brief?: string }): void
  approve(jobId: string, rid?: string): void
  choose(jobId: string, n: number, rid?: string): Promise<void>
  remove(jobId: string): void
  setProfile(jobId: string, profile: string, rid?: string): void
  setAgent(jobId: string, model: string | null, auth: 'subscription' | 'api_key' | null, rid?: string): void
  setBrief(jobId: string, text: string, rid?: string): void
  resume(): void
  hold(jobId: string): void
  release(jobId: string): void
  readonly held: ReadonlySet<string>
  add(scanPath: string, source?: string): string
  takenPath(name: string): string
  paused: string | null
  /** The billing every run takes over its own choice since the API credit ran out (fallback_subscription); null: none. */
  authOverride?: 'subscription' | 'api_key' | null
}

/** The tolerance profiles the window offers. */
export interface ProfileInfo {
  name: string
  label: string
  tolerance: number
  minWithinPct: number
  maxDeviation: number
  maxVolumeErrorPct: number
}

/** A control the job's inbox (watchInbox) would drop: pause only while running, resume only while paused, stop and accept once. */
const ignoredByInbox = (type: string, s: { status: string; stopRequested: boolean; accepted: boolean }) =>
  (type === 'pause' && s.status !== 'running') || (type === 'resume' && s.status !== 'paused') || (type === 'stop' && s.stopRequested) || (type === 'accept' && s.accepted)

export async function startPilotServer({
  root,
  port = 7420,
  queue,
  profiles = [],
  defaultProfile = null,
  pricing = { currency: 'USD', models: {} },
  agent = { models: [], defaultModel: null, defaultAuth: 'subscription', apiKey: false, onCreditExhausted: 'pause_queue' },
  settings,
  intake,
  assist,
}: {
  root: string
  port?: number
  queue?: QueueControl
  profiles?: ProfileInfo[]
  defaultProfile?: string | null
  /** Token prices, for the window's cost estimate. */
  pricing?: Pricing
  /** The models offered, the defaults, and whether an API key is there to pay with. */
  agent?: AgentInfo
  /** The settings page: read, and save (throws a message for the window). */
  settings?: { get(): Settings; set(raw: unknown): Settings }
  /** The brief's intake: drafts a brief and its questions from a scan and the person's line. */
  intake?: (scan: string, line: string, profile: string | null, auth: 'subscription' | 'api_key' | null) => Promise<BriefDraft>
  /** The note's assistant: drafts a note from the person's line, the view they see and the job's journal. */
  assist?: (events: JournalEvent[], request: AssistRequest) => Promise<AssistDraft>
}): Promise<PilotServer> {
  const jobsDir = join(root, 'jobs')
  /** A model and billing the window may choose: offered in the config, and a key there when it asks for credits. */
  const checkAgent = (model: string | null, auth: string | null): string | null =>
    model !== null && !agent.models.some((m) => m.id === model)
      ? `no model ${model} in agent.models`
      : auth !== null && auth !== 'subscription' && auth !== 'api_key'
        ? 'auth: subscription or api_key'
        : auth === 'api_key' && !agent.apiKey
          ? 'no API key in orchestrator/.env'
          : null
  const jobDir = (id: string) => (JOB_ID.test(id) ? join(jobsDir, id) : null)
  /** Whether a path the journal names lies in the job's own folder or deliverables: the journal is written by
   *  a job whose agent wrote files too, so a path read from it is served only from there. */
  const ownFile = (id: string, p: string) =>
    [join(jobsDir, id), join(root, 'outbox', id)].some((d) => {
      const rel = relative(resolve(d), resolve(p))
      return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
    })

  // Each job's summary is kept until its journal changes: the window asks every 3 s, and most journals are done growing.
  const listJobs = (): JobSummary[] => {
    const order = queue?.order() ?? []
    const ids = (existsSync(jobsDir) ? readdirSync(jobsDir) : []).filter((id) => JOB_ID.test(id) && existsSync(join(jobsDir, id, 'journal.jsonl')))
    return ids
      .map((jobId) => {
        const summary = cachedDerived(join(jobsDir, jobId, 'journal.jsonl'), 'summary', (events) => summarize(jobId, events))
        const at = order.indexOf(jobId)
        return { ...summary, position: at >= 0 ? at : null, held: at >= 0 && Boolean(queue?.held.has(jobId)) }
      })
      .sort((a, b) => String(b.created).localeCompare(String(a.created)))
  }
  const summarize = (jobId: string, events: JournalEvent[]): Omit<JobSummary, 'position' | 'held'> => {
    const s = jobState(events)
    const metrics = keptSnapshots(events).filter((e) => e.data.metrics?.withinPct !== undefined).at(-1)?.data.metrics
    // A job that ended is told by the figure that decided it, the final validation's; not when its result was then picked by hand.
    const v = s.lastValidation
    const final = s.status !== 'running' && s.status !== 'paused' && s.chosenSnapshot === null && v?.phase === 'final' && v.metrics.withinPct !== undefined ? v : null
    const usage = events.filter((e): e is JournalEvent<'usage.recorded'> => e.type === 'usage.recorded' && Boolean(e.data.total))
    return {
      jobId,
      scan: s.scan,
      status: s.status,
      stage: s.stage,
      snapshots: s.snapshots,
      created: s.created,
      mode: s.mode,
      attempts: s.attempts,
      endReason: s.endReason,
      withinPct: final?.metrics.withinPct ?? metrics?.withinPct ?? null,
      tolerance: final ? final.criteria.tolerance : (metrics?.tolerance ?? null),
      turns: usage.reduce((n, e) => n + e.data.turn, 0),
      criteriaMet: s.lastValidation?.phase === 'final' ? s.lastValidation.met : null,
      profile: s.profile,
      runStarted: s.runStarted,
      runEnded: s.runEnded,
      model: s.runModel ?? s.agentModel,
      auth: s.runAuth ?? s.agentAuth,
      // Sessions that wrote no total (killed, still running) included, at the configured price.
      costUsd: journalSpend(events, pricing).costUsd ?? null,
      control: s.status !== 'running' && s.status !== 'paused' ? null : s.accepted ? 'accepted' : s.stopRequested ? 'stopping' : s.status === 'paused' && s.resumeWaiting ? 'waiting' : null,
      tokens: usage.reduce((n, e) => n + e.data.usage.input_tokens + e.data.usage.output_tokens + (e.data.usage.cache_read_input_tokens ?? 0) + (e.data.usage.cache_creation_input_tokens ?? 0), 0),
    }
  }

  // A job's journal, read again only when it has changed (shared with the queue and the billing): each file
  // the window asks for (a scan, a deviation map, a snapshot's STEP) needs it, and scrubbing a long job asks for many.
  const eventsOf = (dir: string): JournalEvent[] => cachedEvents(join(dir, 'journal.jsonl'))

  /** The scan as one indexed mesh, made once per job. */
  const scanMesh = (dir: string): Promise<string> => {
    const scanPath = jobState(eventsOf(dir)).scan
    if (!scanPath) throw new Error('job has no scan')
    return made(join(dir, 'scan-mesh.bin'), { kind: 'scan', scanPath })
  }

  /** A snapshot's deviation map: each scan vertex's signed distance to its model. */
  const deviation = async (dir: string, n: number): Promise<string | null> => {
    const event = eventsOf(dir).find((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created' && e.data.n === n)
    if (!event?.data.model || !existsSync(event.data.model)) return null
    const scanMeshPath = await scanMesh(dir)
    return made(join(dir, 'snapshots', String(n), 'deviation.bin'), { kind: 'deviation', scanMeshPath, modelPath: event.data.model, pose: event.data.scanPose ?? null })
  }

  /** Drafts (a brief, a note) one at a time, each a headless app or an LLM call: one whose window gave up (its socket closed) while it
   *  waited its turn is not made. shortcut: one already started runs to its end; aborting it needs a signal into runPlanner. */
  const draftTurn = limiter(1)
  const oneDraft = <T>(req: IncomingMessage, make: () => Promise<T>) =>
    draftTurn(() => (req.socket.destroyed ? Promise.reject(new Error('given up by the window')) : make()))

  const send = (res: ServerResponse, status: number, body: string | Buffer, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(body)
  }
  // A built asset's name carries its hash and a snapshot's files are never rewritten: the browser keeps them.
  const FOREVER = 'private, max-age=31536000, immutable'
  // Every file carries a tag of its size and time: one the browser has already (a job's scan of a few
  // hundred megabytes, opened again) costs a 304, not the whole file again.
  const sendFile = (req: IncomingMessage, res: ServerResponse, path: string, type = 'application/octet-stream', cache?: string) => {
    const st = statSync(path)
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`
    const head = { etag, ...(cache ? { 'cache-control': cache } : {}) }
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, head)
      return res.end()
    }
    res.writeHead(200, { 'content-type': type, 'content-length': st.size, ...head })
    if (req.method === 'HEAD') return res.end()
    // A file gone between the stat and the open, or a download given up: neither may throw past here or leave the file open.
    pipeline(createReadStream(path), res).catch(() => {})
  }

  const billingInfo = () => {
    const b = readBilling(root)
    return { defaultAuth: b.defaultAuth ?? agent.defaultAuth, chosen: b.defaultAuth, apiKey: agent.apiKey, credits: creditsLeft(root, b, pricing), override: queue?.authOverride ?? null }
  }
  const queueInfo = () => ({ serving: Boolean(queue), paused: queue?.paused ?? null })

  const readBody = (req: IncomingMessage, max = BODY_MAX) =>
    new Promise<string>((done, fail) => {
      let size = 0
      const chunks: Buffer[] = []
      // Past the limit the rest is read and dropped, so the window still gets an answer.
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size <= max) chunks.push(c)
      })
      req.on('end', () => (size > max ? fail(new Error('body too large')) : done(Buffer.concat(chunks).toString('utf8'))))
      req.on('error', fail)
    })

  let port_ = 0
  /** Only this machine's own addresses: a page from elsewhere that rebinds a
   *  name to 127.0.0.1 is turned away by its Host. */
  const hostOk = (req: IncomingMessage) => new RegExp(`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port_}$`).test(req.headers.host ?? '')
  /** A write must come from the window itself: JSON (so a cross-site form or
   *  no-cors fetch cannot send it without a preflight) and our own Origin. */
  const writeOk = (req: IncomingMessage) =>
    /^application\/json\b/.test(req.headers['content-type'] ?? '') && (req.headers.origin === undefined || req.headers.origin === `http://${req.headers.host}`)

  // A scan's brief rides in its upload's query (set in the same tick as the job, so the queue cannot start it first): room for 4000 characters, encoded.
  /** A job run again from its scan, from scratch, with what the person changed first: profile, agent, billing, brief.
   *  All checked before anything is written, then written in one go, so the queue cannot start the run
   *  between a setting and the next. A field left out keeps what the job had; model or auth null is the default.
   *  A running or paused job is stopped first and queued once its run has ended. */
  const restart = (jobId: string, b: { profile?: unknown; model?: unknown; auth?: unknown; brief?: unknown }) => {
    const dir = jobDir(jobId)
    if (!dir || !existsSync(dir)) throw new Error(`no job ${jobId}`)
    const status = jobState(eventsOf(dir)).status
    if (status === 'queued') throw new Error(`${jobId} is queued already`)
    if (b.profile !== undefined && !profiles.some((p) => p.name === b.profile)) throw new Error(`no profile ${String(b.profile)}`)
    const agentSet = b.model !== undefined || b.auth !== undefined
    const model = (b.model ?? null) as string | null
    const auth = (b.auth ?? null) as 'subscription' | 'api_key' | null
    const agentError = agentSet ? checkAgent(model, auth) : null
    if (agentError) throw new Error(agentError)
    if (b.brief !== undefined && (typeof b.brief !== 'string' || b.brief.length > NOTE_TEXT_MAX)) throw new Error(`brief: up to ${NOTE_TEXT_MAX} characters`)
    queue!.restart(jobId, { ...(b.profile !== undefined ? { profile: b.profile as string } : {}), ...(agentSet ? { agentSet, model, auth } : {}), ...(b.brief !== undefined ? { brief: b.brief as string } : {}) })
  }

  const http = createServer({ maxHeaderSize: 64 * 1024 }, async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const parts = url.pathname.split('/').filter(Boolean)
    if (!hostOk(req)) return send(res, 421, '{"error":"wrong host"}')
    // A change from the window reaches every open window at once, not at the next look.
    if (req.method === 'POST') res.on('finish', () => setImmediate(pushLive))
    try {
      // POST /api/billing { defaultAuth?: subscription | api_key | null, balanceUsd?: number | null }: who pays for new jobs, the Console's balance.
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'billing' && parts.length === 2) {
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        try {
          const body = JSON.parse(await readBody(req)) as { defaultAuth?: unknown; balanceUsd?: unknown }
          const b = readBilling(root)
          if (body.defaultAuth !== undefined) {
            if (body.defaultAuth !== null && body.defaultAuth !== 'subscription' && body.defaultAuth !== 'api_key') throw new Error('defaultAuth: subscription, api_key or null')
            if (body.defaultAuth === 'api_key' && !agent.apiKey) throw new Error('no API key in orchestrator/.env')
            b.defaultAuth = body.defaultAuth
          }
          if (body.balanceUsd !== undefined) {
            if (body.balanceUsd !== null && (typeof body.balanceUsd !== 'number' || !Number.isFinite(body.balanceUsd) || body.balanceUsd < 0 || body.balanceUsd > 1e7)) throw new Error('balanceUsd: the Console balance in USD')
            b.credits = body.balanceUsd === null ? null : { balanceUsd: body.balanceUsd, asOf: new Date().toISOString() }
          }
          writeBilling(root, b)
          // The person has seen to the billing (a top-up, another default): the credit fallback is theirs to undo.
          if (queue) queue.authOverride = null
          return send(res, 200, JSON.stringify(billingInfo()))
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
      }
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'settings' && parts.length === 2) {
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        if (!settings) return send(res, 503, '{"error":"no settings: start Eitri with eitri serve"}')
        try {
          return send(res, 200, JSON.stringify(settings.set(JSON.parse(await readBody(req)))))
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
      }
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'queue' && parts.length === 2) {
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
        try {
          const body = JSON.parse(await readBody(req)) as { action?: string; jobId?: unknown; to?: unknown; profile?: unknown; model?: unknown; auth?: unknown; brief?: unknown }
          const jobId = typeof body.jobId === 'string' && JOB_ID.test(body.jobId) ? body.jobId : null
          if (body.action === 'resume') {
            queue.resume()
            return send(res, 202, '{}')
          }
          if (!jobId) throw new Error('jobId')
          if (body.action === 'move' && Number.isInteger(body.to)) queue.move(jobId, body.to as number)
          else if (body.action === 'cancel') queue.cancel(jobId)
          else if (body.action === 'requeue') queue.requeue(jobId, 'fresh')
          else if (body.action === 'restart') restart(jobId, body)
          else if (body.action === 'hold') queue.hold(jobId)
          else if (body.action === 'release') queue.release(jobId)
          // A result found wrong while its notes are still open: a correction pass carries on with them.
          else if (body.action === 'rework') queue.requeue(jobId, 'correction', 'open notes on the result')
          else if (body.action === 'delete') queue.remove(jobId)
          else throw new Error('action: move (with to), cancel, requeue, restart, rework, hold, release, delete or resume')
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
        return send(res, 202, '{}')
      }
      // POST /api/intake?name=<file>&line=<text>[&profile=<p>][&auth=<billing>], the scan's bytes as the body: a draft brief, no job.
      // Or ?job=<id>, no body: from that job's own scan, for its restart.
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'intake' && parts.length === 2) {
        // As a scan's upload: raw bytes from our own Origin only.
        if (!/^application\/octet-stream\b/.test(req.headers['content-type'] ?? '') || (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`))
          return send(res, 403, '{"error":"send the scan from the pilot window"}')
        if (!intake) return send(res, 503, '{"error":"no intake: start Eitri with eitri serve"}')
        const profile = url.searchParams.get('profile') || null
        if (profile && !profiles.some((p) => p.name === profile)) return send(res, 400, JSON.stringify({ error: `no profile ${profile}` }))
        // The billing chosen in the dialog pays for the draft too, not only for the job.
        const auth = (url.searchParams.get('auth') || null) as 'subscription' | 'api_key' | null
        if (auth !== null && auth !== 'subscription' && auth !== 'api_key') return send(res, 400, '{"error":"auth: subscription or api_key"}')
        const line = (url.searchParams.get('line') ?? '').trim()
        if (line.length > NOTE_TEXT_MAX) return send(res, 400, JSON.stringify({ error: `line: up to ${NOTE_TEXT_MAX} characters` }))
        const jobId = url.searchParams.get('job')
        if (jobId !== null) {
          const dir = jobDir(jobId)
          const scan = dir && existsSync(dir) ? jobState(eventsOf(dir)).scan : null
          if (!scan || !existsSync(scan)) return send(res, 404, JSON.stringify({ error: `no scan for job ${jobId}` }))
          try {
            return send(res, 200, JSON.stringify(await oneDraft(req, () => intake(scan, line, profile, auth))))
          } catch (e) {
            return send(res, 502, JSON.stringify({ error: `intake: ${e instanceof Error ? e.message : String(e)}` }))
          }
        }
        const name = basename(url.searchParams.get('name') ?? '').replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '')
        if (!name || !SCAN_EXTENSIONS.includes(extname(name).toLowerCase())) return send(res, 400, JSON.stringify({ error: `a scan file: ${SCAN_EXTENSIONS.join(', ')}` }))
        if (Number(req.headers['content-length'] ?? 0) > UPLOAD_MAX) return send(res, 413, '{"error":"scan too large"}')
        // shortcut: the scan is sent again when the job is queued (one more local upload), rather than kept here and named by a token.
        const dir = mkdtempSync(join(tmpdir(), 'eitri-intake-scan-'))
        try {
          const refused = await receiveScan(req, join(dir, name))
          if (refused) return send(res, 400, JSON.stringify({ error: refused }))
          return send(res, 200, JSON.stringify(await oneDraft(req, () => intake(join(dir, name), line, profile, auth))))
        } catch (e) {
          return send(res, 502, JSON.stringify({ error: `intake: ${e instanceof Error ? e.message : String(e)}` }))
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
      // POST /api/scans?name=<file>[&profile=<p>][&first=1], the scan's bytes as the body: a new queued job.
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'scans' && parts.length === 2) {
        // Raw bytes, but only as application/octet-stream from our own Origin: that type needs a CORS preflight, so no other site can send one.
        if (!/^application\/octet-stream\b/.test(req.headers['content-type'] ?? '') || (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`))
          return send(res, 403, '{"error":"send the scan from the pilot window"}')
        if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
        const name = basename(url.searchParams.get('name') ?? '').replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '')
        if (!name || !SCAN_EXTENSIONS.includes(extname(name).toLowerCase())) return send(res, 400, JSON.stringify({ error: `a scan file: ${SCAN_EXTENSIONS.join(', ')}` }))
        const profile = url.searchParams.get('profile')
        if (profile && !profiles.some((p) => p.name === profile)) return send(res, 400, JSON.stringify({ error: `no profile ${profile}` }))
        const model = url.searchParams.get('model') || null
        const auth = (url.searchParams.get('auth') || null) as AgentInfo['defaultAuth'] | null
        const agentError = checkAgent(model, auth)
        if (agentError) return send(res, 400, JSON.stringify({ error: agentError }))
        const brief = (url.searchParams.get('brief') ?? '').trim()
        if (brief.length > NOTE_TEXT_MAX) return send(res, 400, JSON.stringify({ error: `brief: up to ${NOTE_TEXT_MAX} characters` }))
        if (Number(req.headers['content-length'] ?? 0) > UPLOAD_MAX) return send(res, 413, '{"error":"scan too large"}')
        const target = queue.takenPath(name)
        const refused = await receiveScan(req, target)
        if (refused) return send(res, 400, JSON.stringify({ error: refused }))
        const jobId = queue.add(target, name)
        if (profile) queue.setProfile(jobId, profile)
        if (model || auth) queue.setAgent(jobId, model, auth)
        if (brief) queue.setBrief(jobId, brief)
        if (url.searchParams.get('first') === '1') queue.move(jobId, 0)
        return send(res, 201, JSON.stringify({ jobId }))
      }
      // POST /api/jobs/<id>/assist { line, image?, hotspots?, places? }: a draft note for the composer, nothing written.
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'jobs' && parts[3] === 'assist' && parts.length === 4) {
        const dir = jobDir(parts[2])
        if (!dir || !existsSync(dir)) return send(res, 404, '{"error":"not found"}')
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        if (!assist) return send(res, 503, '{"error":"no assistant: start Eitri with eitri serve"}')
        let request
        try {
          request = parseAssistRequest(JSON.parse(await readBody(req, ASSIST_BODY_MAX)))
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
        try {
          return send(res, 200, JSON.stringify(await oneDraft(req, () => assist(eventsOf(dir), request))))
        } catch (e) {
          return send(res, 502, JSON.stringify({ error: `assistant: ${e instanceof Error ? e.message : String(e)}` }))
        }
      }
      if (req.method === 'POST') {
        const dir = parts[0] === 'api' && parts[1] === 'jobs' && parts[2] ? jobDir(parts[2]) : null
        if (!dir || !existsSync(dir) || parts.length !== 4 || (parts[3] !== 'notes' && parts[3] !== 'control')) return send(res, 404, '{"error":"not found"}')
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        let request
        try {
          const body = JSON.parse(await readBody(req))
          request = parseRequest(parts[3] === 'notes' ? { ...body, type: 'note' } : body)
          if (parts[3] === 'control' && request.type === 'note') throw new Error('type: pause, resume, stop or accept')
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
        const status = jobState(eventsOf(dir)).status
        const live = status === 'running' || status === 'paused'
        if (request.type === 'profile') {
          if (!profiles.some((p) => p.name === request.profile)) return send(res, 400, JSON.stringify({ error: `no profile ${request.profile}` }))
          if (status === 'queued' && queue) queue.setProfile(parts[2], request.profile, request.rid)
          else if (live) appendRequest(join(dir, 'inbox.jsonl'), request)
          else return send(res, 409, JSON.stringify({ error: `the job is ${status}` }))
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        if (request.type === 'brief') {
          if (live) return send(res, 409, JSON.stringify({ error: `the job is ${status}: leave a note instead` }))
          if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
          queue.setBrief(parts[2], request.text, request.rid)
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        if (request.type === 'agent') {
          const agentError = checkAgent(request.model, request.auth)
          if (agentError) return send(res, 400, JSON.stringify({ error: agentError }))
          // A running agent switches at its next safe point, through the job's inbox.
          if (live) appendRequest(join(dir, 'inbox.jsonl'), request)
          else if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
          else queue.setAgent(parts[2], request.model, request.auth, request.rid)
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        if (request.type === 'choose') {
          if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
          try {
            await queue.choose(parts[2], request.n, request.rid)
          } catch (e) {
            return send(res, 409, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
          }
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        if (request.type === 'approve') {
          if (status !== 'needs_review') return send(res, 409, JSON.stringify({ error: `the job is ${status}` }))
          if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
          queue.approve(parts[2], request.rid)
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        // Queued or ended: the change waits in the inbox with the note it changes, for the next run.
        if (request.type === 'note_priority') {
          appendRequest(join(dir, 'inbox.jsonl'), request)
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        if (request.type !== 'note' && !live) return send(res, 409, JSON.stringify({ error: `the job is ${status}` }))
        // What the job's inbox would ignore is refused here, so the window takes back what it showed.
        if (request.type !== 'note' && ignoredByInbox(request.type, jobState(eventsOf(dir)))) return send(res, 409, JSON.stringify({ error: `${request.type}: the job is ${status}` }))
        // A note on a queued job waits in its inbox for the run; one on a finished job re-queues it for a correction pass.
        const ended = !live && status !== 'queued'
        // Nothing to correct (cancelled before it ran, failed at the start): a note would start a whole run from the scan, on tokens.
        if (request.type === 'note' && ended && !jobState(eventsOf(dir)).lastResult) return send(res, 409, JSON.stringify({ error: `the job is ${status} and has no result to correct: start it again instead` }))
        if (request.type === 'note' && ended && !queue) return send(res, 409, JSON.stringify({ error: `the job is ${status}; notes on a result need eitri serve` }))
        appendRequest(join(dir, 'inbox.jsonl'), request)
        if (request.type === 'note' && ended) queue!.requeue(parts[2], 'correction', 'notes on the result')
        return send(res, 202, JSON.stringify({ rid: request.rid }))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '{"error":"method not allowed"}')
      if (parts[0] === 'api') {
        if (parts[1] === 'jobs' && parts.length === 2) return send(res, 200, JSON.stringify(listJobs()))
        if (parts[1] === 'settings' && parts.length === 2) return settings ? send(res, 200, JSON.stringify(settings.get())) : send(res, 404, '{"error":"no settings: start Eitri with eitri serve"}')
        if (parts[1] === 'profiles' && parts.length === 2) return send(res, 200, JSON.stringify({ profiles, defaultProfile: settings?.get().defaultProfile ?? defaultProfile, pricing, agent: { ...agent, apiKey: agent.apiKey, defaultAuth: readBilling(root).defaultAuth ?? agent.defaultAuth } }))
        if (parts[1] === 'queue' && parts.length === 2) return send(res, 200, JSON.stringify(queueInfo()))
        if (parts[1] === 'billing' && parts.length === 2) return send(res, 200, JSON.stringify(billingInfo()))
        if (parts[1] === 'jobs' && parts[3] === 'report.md' && parts.length === 4) {
          const dir = jobDir(parts[2])
          const report = (() => {
            if (!dir || !existsSync(join(dir, 'journal.jsonl'))) return null
            // The run's own export folder: a snapshot chosen as the result since has no report of its own.
            const finished = eventsOf(dir).filter((e): e is JournalEvent<'job.finished'> => e.type === 'job.finished').at(-1)
            return finished ? join(dirname(finished.data.step), 'report.md') : null
          })()
          return report && ownFile(parts[2], report) && existsSync(report) ? sendFile(req, res, report, 'text/markdown; charset=utf-8') : send(res, 404, '{"error":"no report yet"}')
        }
        const dir = parts[1] === 'jobs' && parts[2] ? jobDir(parts[2]) : null
        if (!dir || !existsSync(dir)) return send(res, 404, '{"error":"no such job"}')
        if (parts[3] === 'scan.bin') return sendFile(req, res, await scanMesh(dir), undefined, 'no-cache')
        // The scan's regions as Analyze left them, and which each vertex of scan.bin belongs to (a Uint16 each, 0: none).
        if (parts[3] === 'regions.json' || parts[3] === 'regions.bin') {
          const regionsPath = join(dir, 'regions.json')
          if (!existsSync(regionsPath)) return send(res, 404, '{"error":"no regions"}')
          if (parts[3] === 'regions.json') return sendFile(req, res, regionsPath, 'application/json', 'no-cache')
          const bin = join(dir, 'regions.bin')
          // Regions written again (the job started again) outdate the vertices sorted by the old ones.
          if (statSync(bin, { throwIfNoEntry: false })?.mtimeMs! < statSync(regionsPath).mtimeMs) rmSync(bin, { force: true })
          const noise = eventsOf(dir).filter((e): e is JournalEvent<'analysis.created'> => e.type === 'analysis.created').at(-1)?.data.graph.noise ?? null
          return sendFile(req, res, await made(bin, { kind: 'regions', scanMeshPath: await scanMesh(dir), regionsPath, band: fitBand(noise) }), undefined, 'no-cache')
        }
        if (parts[3] === 'model.step' && parts.length === 4) {
          const step = jobState(eventsOf(dir)).lastResult?.step
          if (!step || !ownFile(parts[2], step) || !existsSync(step)) return send(res, 404, '{"error":"no STEP yet"}')
          res.setHeader('content-disposition', `attachment; filename="${basename(step).replace(/"/g, '')}"`)
          return sendFile(req, res, step, 'model/step')
        }
        if (parts[3] === 'snapshots' && /^\d+$/.test(parts[4] ?? '')) {
          const n = Number(parts[4])
          if (parts[5] === 'model.stl') {
            const path = join(dir, 'snapshots', String(n), 'model.stl')
            return existsSync(path) ? sendFile(req, res, path, 'model/stl', FOREVER) : send(res, 404, '{"error":"no model in this snapshot"}')
          }
          if (parts[5] === 'model.step') {
            const path = join(dir, 'snapshots', String(n), 'model.step')
            return existsSync(path) ? sendFile(req, res, path, 'model/step', FOREVER) : send(res, 404, '{"error":"no STEP in this snapshot"}')
          }
          if (parts[5] === 'deviation.bin') {
            const path = await deviation(dir, n)
            return path ? sendFile(req, res, path, undefined, FOREVER) : send(res, 404, '{"error":"no model in this snapshot"}')
          }
        }
        return send(res, 404, '{"error":"not found"}')
      }
      // The pilot app; any other path is the app's own page.
      const file = normalize(join(PILOT_DIST, url.pathname === '/' ? 'index.html' : url.pathname))
      const inDist = file.startsWith(PILOT_DIST) || `${file}${sep}` === PILOT_DIST
      if (inDist && existsSync(file) && statSync(file).isFile()) return sendFile(req, res, file, TYPES[extname(file)] ?? 'application/octet-stream', url.pathname.startsWith('/assets/') ? FOREVER : 'no-cache')
      const index = join(PILOT_DIST, 'index.html')
      if (existsSync(index)) return send(res, 200, readFileSync(index), TYPES['.html'])
      return send(res, 503, 'Pilot window not built: npm --prefix pilot ci && npm --prefix pilot run build', 'text/plain; charset=utf-8')
    } catch (e) {
      return send(res, 500, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
    }
  })

  // /ws?job=<id>[&after=<seq>]: the journal so far (or after the event the window already has,
  // when it reconnects), then each new event as it is written.
  // /ws?live=1: the job list, the queue and the billing, sent when they change.
  const wss = new WebSocketServer({ noServer: true })
  const pumps = new Set<() => void>()
  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const ours = url.pathname === '/ws' && hostOk(req) && (req.headers.origin === undefined || req.headers.origin === `http://${req.headers.host}`)
    if (ours && url.searchParams.get('live') === '1') return wss.handleUpgrade(req, socket, head, watchLive)
    const dir = ours ? jobDir(url.searchParams.get('job') ?? '') : null
    if (!dir || !existsSync(join(dir, 'journal.jsonl'))) return socket.destroy()
    const after = Number(url.searchParams.get('after') ?? -1)
    wss.handleUpgrade(req, socket, head, (ws) => tail(ws, join(dir, 'journal.jsonl'), Number.isFinite(after) ? after : -1))
  })

  // What every window shows whichever job it follows, sent to each when it changes; looked at only while a window is open.
  const LIVE_MS = 1000
  const watchers = new Set<WebSocket>()
  let sent: Record<string, string> = {}
  let liveTimer: ReturnType<typeof setInterval> | null = null
  const liveMessages = () => ({ jobs: JSON.stringify({ type: 'jobs', data: listJobs() }), queue: JSON.stringify({ type: 'queue', data: queueInfo() }), billing: JSON.stringify({ type: 'billing', data: billingInfo() }) })
  function pushLive() {
    if (!watchers.size) return
    let now: Record<string, string>
    try {
      now = liveMessages()
    } catch {
      return
    }
    for (const [k, msg] of Object.entries(now)) if (sent[k] !== msg) for (const ws of watchers) if (ws.readyState === ws.OPEN) ws.send(msg)
    sent = now
  }
  const watchLive = (ws: WebSocket) => {
    watchers.add(ws)
    try {
      // To this window only: `sent` stays what the others have, so a change they have not had yet still reaches them.
      const now = liveMessages()
      for (const msg of Object.values(now)) ws.send(msg)
      if (watchers.size === 1) sent = now
    } catch {
      // A job folder half written: the next look sends it.
    }
    liveTimer ??= setInterval(pushLive, LIVE_MS)
    ws.on('close', () => {
      watchers.delete(ws)
      if (!watchers.size && liveTimer) {
        clearInterval(liveTimer)
        liveTimer = null
      }
    })
  }

  const tail = (ws: WebSocket, path: string, after: number) => {
    let offset = 0
    // Bytes, not text: a chunk may end inside a multibyte character, which decoded alone would be lost.
    let partial: Buffer = Buffer.alloc(0)
    const pump = () => {
      // The job was deleted from the queue: its window is closed, the server goes on.
      const size = statSync(path, { throwIfNoEntry: false })?.size
      if (size === undefined) return ws.close()
      if (size <= offset) return
      const fd = openSync(path, 'r')
      const buf = Buffer.alloc(size - offset)
      readSync(fd, buf, 0, buf.length, offset)
      closeSync(fd)
      offset = size
      const [lines, rest] = completeLines(Buffer.concat([partial, buf]))
      partial = rest
      const events = lines.flatMap((l) => {
        try {
          const e = l.trim() ? JSON.parse(l) : null
          return e && !(e.seq <= after) ? [e] : []
        } catch {
          return []
        }
      })
      if (events.length && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'events', events }))
    }
    pump()
    pumps.add(pump)
    const timer = setInterval(pump, TAIL_MS)
    ws.on('close', () => {
      clearInterval(timer)
      pumps.delete(pump)
    })
    // Read-only: anything the window sends is ignored until the controls of Phase 4.
  }

  await new Promise<void>((done, fail) => {
    http.once('error', fail)
    http.listen(port, '127.0.0.1', done)
  })
  const actual = (http.address() as { port: number }).port
  port_ = actual
  return {
    url: `http://127.0.0.1:${actual}/`,
    close: async () => {
      // The job's last events (its end) were written just before: send them first.
      for (const pump of pumps) pump()
      if (liveTimer) clearInterval(liveTimer)
      for (const c of wss.clients) c.close()
      await new Promise<void>((done) => http.close(() => done()))
      await Promise.allSettled(runningMeshTasks())
    },
  }
}
