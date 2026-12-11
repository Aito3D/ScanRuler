// SPDX-License-Identifier: AGPL-3.0-only
// One job, end to end: open the scan headless, let the agent model it through
// the proxy, export the STEP and the project. The journal and snapshots live in
// jobs/<jobId>/, the deliverables in outbox/<jobId>/. A job whose process died
// is recovered from its journal: its last saved project is reloaded and a new
// agent carries on from there.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { CONTEXT_RENEW_TOKENS, contextTokens, forgetSession, outOfQuota, runAgent, runPlanner, weightedTokens, type AgentResult, type AuthMode } from './agent.ts'
import { costOf, loadConfig, profileOf, type Config, type Pricing } from './config.ts'
import { buildFeatureGraph, poseGraph, type Pose, type ScanReadings } from './core/feature-graph.ts'
import { regionsOf } from './core/regions.ts'
import { parsePlan, planFromGraph } from './core/plan.ts'
import { writeReport } from './report.ts'
import { validate, type Validation } from './validate.ts'
import { pruneJob } from './prune.ts'
import { betterModel, evaluate, excusePlaces, FAR_FROM_LIMIT_PCT, farFromLimit, onlyExplainedLeft, passGained, STALL_CHECKPOINTS, STALL_HAND_OVER, trackStall, type Excuses } from './core/criteria.ts'
import { appendMetrics, readPin, runMetrics } from './metrics.ts'
import type { BudgetHit } from './proxy.ts'
import { Journal, JOB_ID, applyEvent, jobState, readJournal, type JournalEvent } from './journal.ts'
import type { Criteria, FeatureGraph, Plan, RunMode } from '../../shared/src/journal.ts'
import { watchInbox } from './inbox.ts'
import { startProxy } from './proxy.ts'
import {
  AGENT_SYSTEM_PROMPT,
  agentMayCall,
  REPO,
  agentTask,
  bodyCount,
  groupTask,
  exportStep,
  studyTask,
  alignTask,
  axisShare,
  meshFaults,
  loadProjectForModelling,
  openScanForModelling,
  recoveryTask,
  SWITCHED_TASK,
  correctionTask,
  structuralTask,
  rebuildTask,
  continuedTask,
  type ScanInfo,
  PLANNER_SYSTEM_PROMPT,
  plannerInput,
  briefText,
  readScan,
  saveProject,
  startUpstream,
  agentDirOf,
  majorPlaces,
  reviewModel,
  readSheet,
  type Upstream,
  scanFrameOf,
  scanPoseOf,
  type ModelReview,
  upstreamBuildId,
  upstreamVersion,
  PROJECT_EXT,
  NO_BODY_TASK,
  CONNECTION_LOST,
} from './upstream-adapter/index.ts'

export interface RunOptions {
  agent: 'claude' | 'mock'
  auth: AuthMode
  /** Places on the scan the person asked to differ, carried from the job a bench fixture was made from: excused as
   *  an applied note there would be (the fixture's brief keeps the notes' words but loses where they were). */
  excuses?: CarriedExcuse[]
  /** What a job left on the default billing takes now (the window's choice); `auth` when absent. */
  defaultAuth?: () => AuthMode
  /** Billing that wins over the job's own choice now (the queue's credit fallback); null: none. */
  authOverride?: () => AuthMode | null
  model?: string
  /** Override the config's budgets for this run. */
  maxTurns?: number
  timeoutMin?: number
  /** Where jobs/ and outbox/ are; the repository by default. */
  root?: string
  log?: (line: string) => void
  /** Extra environment for the agent process (tests). */
  agentEnv?: Record<string, string>
  /** Profiles, budgets, models; orchestrator/config.json by default. */
  config?: Config
  /** Whether a parallel slot is free for a paused job to resume into (the queue's); always, by default. */
  mayResume?: () => boolean
  /** How long a stopped agent may take to reach its next tool call before it is ended (tests); STOP_GRACE_MS by default. */
  stopGraceMs?: number
}

export interface RunResult {
  jobId: string
  jobDir: string
  outDir: string
  status: 'done' | 'needs_review' | 'failed'
  step?: string
  project?: string
  error?: string
  /** The API key ran out of credit: the queue decides what next. */
  creditExhausted?: boolean
}

/** The proxy halts the agent at its next tool call; an agent deep in a long turn is ended after this all the same. */
export const STOP_GRACE_MS = 60_000

/** The measurement sheet of the analysis in hand, if it was read in the frame the scan stands in now (`pose`): a
 *  correction may be on an earlier run's result, and a recovery may have aligned the scan again. */
export function latestSheet(events: JournalEvent[], pose: Pose): string | null {
  const run = events.slice(events.findLastIndex((e) => e.type === 'analysis.created') + 1)
  const made = run.findLast((e): e is JournalEvent<'sheet.created'> => e.type === 'sheet.created')?.data
  const near = (a: number[], b: number[], by: number) => a.every((v, i) => Math.abs(v - b[i]) <= by)
  return made?.pose && near(made.pose.r, pose.r, 1e-4) && near(made.pose.t, pose.t, 0.01) ? made.sheet : null
}

/** How long the app has to answer after the sheet, before its tab counts as lost. */
const ALIVE_MS = 30_000

/** Reads the measurement sheet and leaves the app fit for the study. These calls go past the proxy, which is what opens
 *  a lost tab again: a hung one would keep the next two calls ten minutes each. `save`: the project with its sections,
 *  which the sheet says are open; without it a restart would lose them. */
export async function takeSheet(o: { up: Upstream; graph: FeatureGraph; pose: Pose; bounds: Parameters<typeof poseGraph>[2]; tolerance: number; save: () => Promise<boolean>; reopen: () => Promise<unknown>; budgetMs?: number; aliveMs?: number }): Promise<{ sheet: string | null; message: string }> {
  const read = await readSheet(o.up, poseGraph(o.graph, o.pose, o.bounds), o.tolerance, o.budgetMs)
  let timer: NodeJS.Timeout | undefined
  const answers = await Promise.race([o.up.call('session_state').then(() => true, () => false), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), o.aliveMs ?? ALIVE_MS)))]).finally(() => clearTimeout(timer))
  if (!answers) {
    // Not opened again: the proxy tries once more at the agent's first call.
    const failed = await o.reopen().then(() => null, (e) => (e instanceof Error ? e.message : String(e)))
    return { sheet: null, message: `the app's tab was lost while the scan was measured${failed ? ` and did not open again (${failed})` : ''}: the agent measures for itself` }
  }
  if (!read.text || !(await o.save())) return { sheet: null, message: 'the scan gave no measurement sheet: the agent measures for itself' }
  return { sheet: read.text, message: `the scan was measured into a sheet: ${read.sections} sections${read.failed.length ? `, not read: ${read.failed.join(', ')}` : ''}` }
}

/** Where a run goes back to when the app loses the part: the newest project, unless it was saved before the alignment
 *  (`since`: the newest snapshot then). The datums are locked by then: on the bare scan the agent could set none. */
export function restartFrom(last: { n: number; project: string } | null, aligned: { project: string; since: number } | null) {
  if (last && last.n > (aligned?.since ?? -1)) return { kind: 'checkpoint' as const, ...last }
  return aligned ? { kind: 'aligned' as const, project: aligned.project } : { kind: 'scan' as const }
}
/** Below this share of the scan's flat area on the axes, the alignment session is run once more. */
const ALIGN_MIN_PCT = 50

const dirs = (root: string, jobId: string) => ({ jobDir: join(root, 'jobs', jobId), outDir: join(root, 'outbox', jobId) })

/** Creates a job for a scan, queued; returns its id. `owned`: this process runs it at once (eitri run), so
 *  runtime.json says so before the job exists as queued, and a serve polling the jobs never starts it too. */
export function createJob(scanPath: string, root: string, source?: string, profile?: string, owned = false): string {
  const scan = resolve(scanPath)
  if (!existsSync(scan)) throw new Error(`No such scan: ${scan}`)
  // A scan taken from the inbox folder is named after the file the person dropped.
  const stem = basename(source ?? scan, extname(source ?? scan)).replace(/[^\w.-]+/g, '_')
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
  let jobId = `${stamp}-${stem}`
  // Two scans of the same name in the same second.
  for (let n = 2; existsSync(join(root, 'jobs', jobId)); n++) jobId = `${stamp}-${stem}-${n}`
  if (owned) {
    mkdirSync(join(root, 'jobs', jobId), { recursive: true })
    writeFileSync(join(root, 'jobs', jobId, 'runtime.json'), JSON.stringify({ pid: process.pid, start: startedAt(process.pid), pids: [], starts: {} }))
  }
  new Journal(join(root, 'jobs', jobId, 'journal.jsonl')).append('job.created', { jobId, scan, units: 'mm', ...(source ? { source } : {}), ...(profile ? { profile } : {}) })
  return jobId
}

/** Creates the job and runs it. */
/** A place on the scan the person asked to differ from it, carried from the job a bench fixture was made from. */
export interface CarriedExcuse { point: [number, number, number]; radius: number; why: string }

export async function runJob(scanPath: string, o: RunOptions & { profile?: string; brief?: string; /** The name the job goes by, for the scan file's. */ source?: string }): Promise<RunResult> {
  const root = o.root ?? REPO
  const jobId = createJob(scanPath, root, o.source, o.profile, true)
  if (o.brief?.trim()) new Journal(join(root, 'jobs', jobId, 'journal.jsonl')).append('job.brief_set', { text: o.brief })
  return execute(jobId, o, 'fresh')
}

/** A process's usage total for the journal: the CLI's own, or, from a process ended before it reported one (renewed,
 *  switched, stopped), its streamed turns summed at the configured price (no price: no cost, never a guess). */
export function sessionTotal(
  agent: { usage: AgentResult['usage']; model?: string; turns: number; costUsd?: number },
  own: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number; turns: number; model?: string },
  pricing: Pricing,
) {
  const { turns, model: ownModel, ...usage } = own
  if (agent.costUsd !== undefined || turns === 0) return { usage: agent.usage, model: agent.model, turn: agent.turns, total: true as const, costUsd: agent.costUsd }
  const model = agent.model ?? ownModel
  const price = model ? pricing.models[model] : undefined
  return { usage, model, turn: turns, total: true as const, costUsd: price ? costOf(usage, price) : undefined }
}

/** Runs a queued job, in the mode it was queued for (from the scan, or a correction pass). */
export async function startQueuedJob(jobId: string, o: RunOptions): Promise<RunResult> {
  const { jobDir } = dirs(o.root ?? REPO, checkJobId(jobId))
  const state = jobState(readJournal(join(jobDir, 'journal.jsonl')))
  if (!state.jobId) throw new Error(`No journal for job ${jobId} in ${jobDir}`)
  if (state.status !== 'queued') throw new Error(`Job ${jobId} is ${state.status}, not queued`)
  const owner = jobOwner(jobDir)
  if (owner) throw new Error(`Job ${jobId} is run by process ${owner}`)
  return execute(jobId, o, state.mode === 'correction' && state.lastResult ? 'correction' : 'fresh')
}

/** Picks up a job whose process died, from its journal. */
export async function recoverJob(jobId: string, o: RunOptions): Promise<RunResult> {
  const { jobDir } = dirs(o.root ?? REPO, checkJobId(jobId))
  // Read only: a mistyped id must not leave a folder behind.
  const state = jobState(readJournal(join(jobDir, 'journal.jsonl')))
  if (!state.jobId) throw new Error(`No journal for job ${jobId} in ${jobDir}`)
  if (state.status !== 'running' && state.status !== 'paused') throw new Error(`Job ${jobId} already ended: ${state.status}`)
  const owner = jobOwner(jobDir)
  if (owner) throw new Error(`Job ${jobId} is still run by process ${owner}; stop it first`)
  killLeftovers(join(jobDir, 'runtime.json'))
  return execute(jobId, o, 'recover')
}

const checkJobId = (jobId: string) => {
  if (!JOB_ID.test(jobId)) throw new Error(`Not a job id: ${jobId}`)
  return jobId
}

/** What jobs/<jobId>/runtime.json holds: the process running the job, and the processes it started (Chrome,
 *  the MCP server, the agent), each with its start time, which tells it from a later process given the same pid. */
interface Runtime {
  pid?: number
  start?: string | null
  pids?: number[]
  starts?: Record<string, string | null>
}

const readRuntime = (path: string): Runtime => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Runtime
  } catch {
    return {}
  }
}

/** When a process started, as ps tells it; null when there is no such process. */
export function startedAt(pid: number): string | null {
  try {
    // One locale and zone: a start time written by one shell is compared with one read by another (serve, recover).
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim() || null
  } catch {
    return null
  }
}

/** Another live process that runs this job (an `eitri run` still going): recovering it would make two writers on one journal. */
export function jobOwner(jobDir: string): number | null {
  const { pid, start } = readRuntime(join(jobDir, 'runtime.json'))
  return pid && pid !== process.pid && start && startedAt(pid) === start ? pid : null
}

/** The headless Chrome, MCP server and agent a killed orchestrator left running. */
function killLeftovers(runtimePath: string) {
  const { pids = [], starts = {} } = readRuntime(runtimePath)
  for (const pid of pids) {
    // Only what we started: a pid since reused (the person's own Chrome after a reboot) has another start time.
    const start = starts[pid]
    if (!start || startedAt(pid) !== start) continue
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* gone already */
    }
  }
}

/** Bumped when what readScan asks upstream for changes: readings cached before are then read again. */
const ANALYZE_CACHE_VERSION = 5

/** The scan's readings (scan_qa, scan_segment), cached by the scan's content and the app's build in
 *  jobs/.cache/analyze: a restart or a new job on the same scan skips them. The graph is made from them each
 *  time, so a change to it applies at once. Without a build id nothing is cached: builds could not be told apart. */
export async function cachedReadings(root: string, scan: string, build: string | null, read: () => Promise<ScanReadings>): Promise<{ readings: ScanReadings; cached: boolean }> {
  if (!build) return { readings: await read(), cached: false }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(scan)) hash.update(chunk as Buffer)
  const path = join(root, 'jobs', '.cache', 'analyze', `${hash.digest('hex')}-${build.replace(/[^\w.-]+/g, '_')}-${ANALYZE_CACHE_VERSION}.json`)
  try {
    return { readings: JSON.parse(readFileSync(path, 'utf8')) as ScanReadings, cached: true }
  } catch {
    // None yet, or unreadable: read again.
  }
  const readings = await read()
  // Cut short, the typing is tried again by the next job rather than kept as it is.
  if (readings.untyped) return { readings, cached: false }
  mkdirSync(dirname(path), { recursive: true })
  // Renamed into place: a reader never takes half a file for the readings.
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(readings))
  renameSync(`${path}.${process.pid}`, path)
  return { readings, cached: false }
}

/** Writes the scan's regions to the job folder (regions.json, what the pilot shows) and says how many; null when
 *  there is none or the file could not be written: the regions are for the eye, no job waits on them. */
export function writeRegions(jobDir: string, readings: ScanReadings, graph: FeatureGraph): number | null {
  try {
    const regions = regionsOf(readings, graph)
    if (!regions.length) return null
    const path = join(jobDir, 'regions.json')
    // Renamed into place: the pilot never reads half a file.
    writeFileSync(`${path}.${process.pid}`, JSON.stringify(regions))
    renameSync(`${path}.${process.pid}`, path)
    return regions.length
  } catch {
    return null
  }
}

async function execute(jobId: string, o: RunOptions, mode: RunMode): Promise<RunResult> {
  const recovering = mode === 'recover'
  const log = o.log ?? (() => {})
  const { jobDir, outDir } = dirs(o.root ?? REPO, jobId)
  const journal = new Journal(join(jobDir, 'journal.jsonl'))
  const before = journal.events()
  const state = jobState(before)
  // Kept current event by event: the proxy's gate and the inbox read it.
  const live = jobState(before)
  journal.onEvent((e) => applyEvent(live, e))
  const scan = state.scan!
  const stem = basename(scan, extname(scan)).replace(/[^\w.-]+/g, '_')
  const started = Date.now()
  const result: RunResult = { jobId, jobDir, outDir, status: 'failed' }
  let carryOn = false

  const cfg = o.config ?? loadConfig()
  // The model chosen for this job in the window wins over the command line and the config.
  const agentModel = state.agentModel ?? o.model ?? cfg.agent.model ?? undefined
  log(`job ${jobId}: ${mode === 'recover' ? 'recovering' : mode === 'correction' ? 'correction pass' : 'starting'}`)
  // Written before anything starts: a recovery or a serve elsewhere sees this process owns the job.
  const runtimePath = join(jobDir, 'runtime.json')
  const runtime: Required<Runtime> = { pid: process.pid, start: startedAt(process.pid), pids: [], starts: {} }
  const ownPids = (pids: number[]) => {
    runtime.pids = pids
    runtime.starts = Object.fromEntries(pids.map((p) => [p, startedAt(p)]))
    writeFileSync(runtimePath, JSON.stringify(runtime))
  }
  ownPids([])
  if (!recovering) journal.append('job.started', { mode, attempt: state.attempts + 1, auth: o.auth, model: agentModel ?? null })
  // A recovered run may bill otherwise than the run it carries on: its spend follows what it runs on.
  else journal.append('agent.switched', { model: agentModel ?? null, auth: o.auth })
  const stopInbox = watchInbox(join(jobDir, 'inbox.jsonl'), journal, live, undefined, o.mayResume)
  journal.append('stage.started', { stage: 'ingest' })
  // The server writes into the whole job folder (Eitri's own snapshots too); the agent names files only in its folder (refusedInCall).
  agentDirOf(jobDir)
  const up = await startUpstream({ outDir: jobDir }).catch((e) => {
    stopInbox()
    throw e
  })
  let appVersion: string | null = null
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  let offStop = () => {}
  const criteria = (): Criteria => {
    const { label: _label, edgeBreak: _edge, ...c } = profileOf(cfg, live.profile).profile
    return c
  }
  const profileName = () => profileOf(cfg, live.profile).name
  const budgets = { ...cfg.budgets, ...(o.maxTurns ? { maxAgentTurns: o.maxTurns } : {}), ...(o.timeoutMin ? { maxWallClockMin: o.timeoutMin } : {}) }

  // What this run has spent, for the budgets the proxy enforces at each tool call.
  const used = { turns: 0, tokens: 0 }
  const overBudget = (): BudgetHit | null => {
    if (used.turns >= budgets.maxAgentTurns) return { what: 'turns', used: used.turns, limit: budgets.maxAgentTurns }
    if (used.tokens >= budgets.maxTokens) return { what: 'tokens', used: Math.round(used.tokens), limit: budgets.maxTokens }
    const minutes = (Date.now() - started - pausedMs()) / 60_000
    if (minutes >= budgets.maxWallClockMin) return { what: 'wall_clock', used: Math.round(minutes), limit: budgets.maxWallClockMin }
    return null
  }
  // A job recovered while paused is still waiting on the person: that time does not count either.
  let pausedSince: number | null = state.status === 'paused' ? Date.now() : null
  let pausedTotal = 0
  journal.onEvent((e) => {
    if (e.type === 'job.paused') pausedSince = Date.now()
    if (e.type === 'job.resumed' && pausedSince !== null) {
      pausedTotal += Date.now() - pausedSince
      pausedSince = null
    }
  })
  const pausedMs = () => pausedTotal + (pausedSince === null ? 0 : Date.now() - pausedSince)
  let creditExhausted = false
  let handedOverOk = true

  /** What the person asked for, in the part frame: the model may differ from the scan there. */
  const excusesNow = async (deliberate = live.finished?.deliberate ?? []): Promise<Excuses> => {
    const pose = await scanPoseOf(up)
    const toPart = ([x, y, z]: number[]) => (pose ? [0, 1, 2].map((i) => pose.r[3 * i] * x + pose.r[3 * i + 1] * y + pose.r[3 * i + 2] * z + pose.t[i]) : [x, y, z])
    // Only what the agent says it applied: a note pending, read or declined excuses nothing yet.
    const asked = live.notes.filter((n) => n.status === 'applied')
    return {
      regions: [
        ...asked.flatMap((n) => (n.anchor.kind === 'region' ? [n.anchor, ...(n.anchor.also ?? [])].map((p) => ({ point: toPart(p.point), radius: p.radius, why: `note: ${n.text}` })) : [])),
        ...(o.excuses ?? []).map((x) => ({ point: toPart(x.point), radius: x.radius, why: `note: ${x.why}` })),
      ],
      features: asked.flatMap((n) => (n.anchor.kind === 'feature' ? [{ feature: n.anchor.feature, why: `note: ${n.text}` }] : [])),
      deliberate,
      explained: live.finished?.explained ?? [],
    }
  }
  /** The review finish_job made, until an upstream tool is called again: the final check then reads the same model. */
  let finishReview: { review: ModelReview; tolerance: number } | null = null
  journal.onEvent((e) => {
    if (e.type === 'tool.called' && agentMayCall(e.data.tool)) finishReview = null
  })
  const check = async (phase: 'checkpoint' | 'final', iteration: number, label: string) => {
    // Results are cached by folder, and every run of the job validates: the run's start keeps them apart.
    const excuses = await excusesNow()
    const reuse = phase === 'final' && finishReview?.tolerance === criteria().tolerance ? finishReview.review : undefined
    finishReview = null
    const v = await validate(up, { jobDir, scanPath: scan, criteria: criteria(), label: `${started}-${label}`, excuses, review: reuse })
    journal.append('validation.result', { metrics: v.metrics, met: v.met, failed: v.failed, profile: profileName(), criteria: criteria(), phase, iteration, byFeature: v.review.byFeature })
    return v
  }

  try {
    ownPids(up.pids())
    appVersion = await upstreamVersion(up)
    // In the try: a malformed upstream.lock.json must not leave Chrome and the MCP server running.
    const pin = readPin()
    if (pin && appVersion && pin.appVersion !== appVersion) {
      journal.append('progress.reported', { message: `upstream ${appVersion} is not the pinned ${pin.appVersion}: run npm --prefix orchestrator run sync:check` })
    }
    let task: string
    let info: ScanInfo
    /** The plan's groups, one agent session each, when the build is split. */
    let split: { plan: Plan; base: string } | null = null
    if (recovering) {
      const from = state.lastProject
      info = from ? await loadProjectForModelling(up, from.project) : await openScanForModelling(up, scan)
      journal.append('job.recovered', { fromSnapshot: from?.n ?? null, project: from?.project ?? null })
      const lastFeatures = [...before].reverse().find((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created' && e.data.n === from?.n)
      task = recoveryTask(info, scan, {
        features: lastFeatures?.data.features ?? [],
        progress: state.progress,
        questions: before.filter((e): e is JournalEvent<'question.opened'> => e.type === 'question.opened').map((e) => `${e.data.question} → assumed: ${e.data.assumption}`),
      })
      log(`reloaded ${from ? `checkpoint ${from.n}` : 'the scan (no checkpoint yet)'}`)
    } else if (mode === 'correction') {
      // The last result, its feature history and all: the notes are applied to it, not to a new model.
      info = await loadProjectForModelling(up, state.lastResult!.project)
      task = correctionTask(info, scan, { summary: state.finished?.summary ?? null })
      log(`reloaded the last result for a correction pass`)
    } else {
      info = await openScanForModelling(up, scan)
      log(`scan open: ${info.triangles} triangles, size ${info.size} mm`)
      journal.append('stage.finished', { stage: 'ingest', ok: true, info: { triangles: info.triangles, vertices: info.vertices, size: info.size } })

      // Analyze: the feature graph, no LLM.
      journal.append('stage.started', { stage: 'analyze' })
      const t0 = Date.now()
      const { readings, cached } = await cachedReadings(o.root ?? REPO, scan, appVersion && `${appVersion}-${upstreamBuildId()}`, () => readScan(up, info))
      const graph = buildFeatureGraph(readings)
      const regions = writeRegions(jobDir, readings, graph)
      journal.append('analysis.created', { graph, ms: Date.now() - t0, ...(regions ? { regions } : {}) })
      // No region at all is a reading that failed, not a part without faces: 28 real jobs planned blind on an answer upstream had spilled to a file.
      const read = readings.regions.length > 0
      if (!read) journal.append('progress.reported', { stage: 'analyze', message: 'the scan read as no region at all: the plan is made without the feature graph (check scan_segment, then npm --prefix orchestrator run sync:check)' })
      journal.append('stage.finished', { stage: 'analyze', ok: read, info: { planes: graph.planes.length, cylinders: graph.cylinders.length, ...Object.fromEntries((['cones', 'spheres', 'tori', 'freeforms'] as const).flatMap((k) => (graph[k]?.length ? [[k, graph[k].length]] : []))), ...(cached ? { cached } : {}) } })

      // Plan: one LLM call, from the graph, the tolerances and the notes left before the start.
      journal.append('stage.started', { stage: 'plan' })
      const t1 = Date.now()
      let plan: Plan | null = null
      try {
        if (o.agent === 'mock') {
          plan = planFromGraph(graph)
          journal.append('plan.created', { plan, by: 'mock', ms: Date.now() - t1 })
        } else {
          const notes = live.notes.filter((n) => n.status === 'pending').map((n) => ({ text: n.text, priority: n.priority }))
          const planCwd = mkdtempSync(join(tmpdir(), 'eitri-plan-'))
          const answer = await runPlanner({
            systemPrompt: PLANNER_SYSTEM_PROMPT,
            input: plannerInput(graph, { part: profileOf(cfg, live.profile).profile.label, ...criteria() }, notes, live.brief),
            cwd: planCwd,
            auth: o.auth,
            model: state.agentModel ?? cfg.agent.planModel ?? agentModel,
            timeoutMs: 5 * 60_000,
          }).finally(() => rmSync(planCwd, { recursive: true, force: true }))
          used.tokens += weightedTokens(answer.usage)
          journal.append('usage.recorded', { usage: answer.usage, model: answer.model, turn: 0 })
          // The call's total too, with its cost: the job's spend and the API credit left count totals only.
          journal.append('usage.recorded', { usage: answer.usage, model: answer.model, turn: 0, total: true, ...(answer.costUsd !== undefined ? { costUsd: answer.costUsd } : {}) })
          plan = parsePlan(answer.text)
          journal.append('plan.created', { plan, by: answer.model ?? 'claude', usage: answer.usage, ms: Date.now() - t1 })
        }
        journal.append('stage.finished', { stage: 'plan', ok: true })
      } catch (e) {
        // The key ran dry already: the build agent would fail the same way, the queue decides what next.
        if (outOfQuota(e instanceof Error ? e.message : String(e), o.auth)) creditExhausted = true
        // Without a plan the build agent plans for itself, as upstream's guides teach it.
        journal.append('stage.finished', { stage: 'plan', ok: false, info: { error: e instanceof Error ? e.message : String(e) } })
      }
      task = agentTask(info, scan, { graph, plan, criteria: criteria(), edgeBreak: profileOf(cfg, live.profile).profile.edgeBreak })
      // The mock agent builds the whole part whatever it is told: it stays one session.
      if (plan && plan.groups.length > 1 && cfg.agent.sessionPerGroup !== false && o.agent === 'claude') split = { plan, base: task }
    }
    if (mode !== 'fresh') journal.append('stage.finished', { stage: 'ingest', ok: true })

    /** The scan as this run aligned it, saved: a build from the scan again, or a tab that crashed, starts there. */
    let aligned: { project: string; since: number } | null = null
    const lastSnapshot = () => journal.events().findLast((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created')?.data.n ?? 0
    const saveAligned = async (): Promise<boolean> => {
      const project = join(jobDir, 'aligned', `${started}${PROJECT_EXT}`)
      try {
        mkdirSync(dirname(project), { recursive: true })
        await saveProject(up, project)
        aligned = { project, since: lastSnapshot() }
        return true
      } catch (e) {
        journal.append('progress.reported', { message: `the aligned scan could not be saved (${e instanceof Error ? e.message : e}): a restart would go back to the scan as opened` })
        return false
      }
    }
    /** A new tab, with the part as it was last saved; says from where. */
    const reopen = async () => {
      if (!up.restartPage) throw new Error('this app cannot restart its tab')
      await up.restartPage()
      const from = restartFrom(live.lastProject, aligned)
      if (from.kind === 'scan') await openScanForModelling(up, scan)
      else await loadProjectForModelling(up, from.project)
      const where = { checkpoint: `checkpoint ${live.lastProject?.n}`, aligned: 'the aligned scan', scan: 'the scan' }[from.kind]
      // Not job.recovered: the run goes on, its stages and clock with it.
      journal.append('progress.reported', { message: `the app's tab crashed or hung: restarted from ${where}` })
      return from.kind === 'checkpoint' ? where : `${where} alone (no model was saved yet)`
    }
    /** The best checkpoint of this run, said at the end when the model handed over measures worse than it. */
    let bestCheckpoint: { n: number; met: boolean; metrics: Validation['metrics'] } | null = null
    /** The best model of the current conversation and the checkpoints since it (trackStall). */
    const stall: Parameters<typeof trackStall>[0] = { since: 0 }
    const stop = new AbortController()
    const armStop = () => (stopTimer ??= setTimeout(() => stop.abort(), o.stopGraceMs ?? STOP_GRACE_MS))
    if (live.stopRequested) armStop()
    offStop = journal.onEvent((e) => e.type === 'job.stop_requested' && armStop())
    // The agent was told to end; it gets a moment to say so, then it is ended.
    proxy = await startProxy({
      up,
      journal,
      jobDir,
      live,
      onStop: () => setTimeout(() => stop.abort(), 3000),
      tolerance: () => criteria().tolerance,
      overBudget,
      // Reset at each session (stall.since): a correction pass gets its own checkpoints.
      mustHandOver: () => stall.since >= STALL_HAND_OVER,
      onBudget: (hit) => journal.append('budget.exceeded', hit),
      onPageLost: reopen,
      onFinish: async (deliberate) => {
        const review = await reviewModel(up, criteria().tolerance)
        finishReview = { review, tolerance: criteria().tolerance }
        return majorPlaces({ ...review, places: excusePlaces(review.places, await excusesNow(deliberate)).held }, criteria().maxDeviation)
      },
      // The STEP as it would be delivered, read back while the agent can still mend it: 6 of 31 real jobs ended on a
      // STEP that was not one closed solid, found only after the agent had gone.
      onFinishStep: async () => {
        if ((await bodyCount(up)) === 0) return []
        const dir = join(jobDir, 'export')
        const verify = (await exportStep(up, join(dir, 'handover.step'), dir)).verify as { ok?: unknown; problems?: unknown; parts?: unknown } | null
        const holes = (await meshFaults(up)).map((w) => `${w} That face is a hole in the part as drawn and printed: build that round or edge another way.`)
        if (!verify || typeof verify !== 'object') return holes
        return [
          ...holes,
          ...(verify.ok === true ? [] : Array.isArray(verify.problems) && verify.problems.length ? verify.problems.map(String) : ['the STEP does not read back as a valid closed solid']),
          ...(typeof verify.parts === 'number' && verify.parts !== 1 ? [`${verify.parts} separate solids: the part is one body`] : []),
        ]
      },
      // The mock agent's few calls take a second: spaced snapshots would leave its run with none to check.
      ...(o.agent === 'mock' ? { snapshotEveryMs: 0 } : {}),
      onCheckpoint: async (n) => {
        const v = await check('checkpoint', 0, `checkpoint-${n}`)
        if (!bestCheckpoint || betterModel(v, bestCheckpoint)) bestCheckpoint = { n, met: v.met, metrics: v.metrics }
        const flat = trackStall(stall, v.metrics)
        const places = majorPlaces(v.review, criteria().maxDeviation)
        return {
          met: v.met, metrics: v.metrics, failed: v.failed,
          // What finish_job would send back, said while the agent is still building (47 of 160 real hand-overs were refused).
          ...(places.length ? { places } : {}),
          ...(!v.met && flat >= STALL_CHECKPOINTS
            ? { stalled: `${flat} checkpoints without gain on the best model of this session (a point within, or a tenth off a deviation). Unless a feature is still missing outright, call finish_job now: on past jobs more tuning past this point did not pay back.` }
            : {}),
        }
      },
    })
    const mcpConfigPath = join(jobDir, 'agent-mcp.json')
    writeFileSync(mcpConfigPath, JSON.stringify(proxy.mcpConfig(), null, 2), { mode: 0o600 })

    /** What the person wants the agent on now: the window's choice, else the defaults. */
    const wanted = () => ({ model: live.agentModel ?? o.model ?? cfg.agent.model ?? null, auth: o.authOverride?.() ?? live.agentAuth ?? o.defaultAuth?.() ?? o.auth })
    let current = { model: agentModel ?? null, auth: o.auth }

    /** What the job has done so far, for a session that starts a fresh conversation on the model as it stands. */
    const soFar = async () => {
      // This run's own events: a part started again from the scan is told nothing of its earlier model (a session
      // read "the model stood at 89.8 %" off the run before it, on a model at 48 %).
      const all = journal.events()
      const events = all.slice(all.map((e) => e.type === 'job.started' && e.data.mode === 'fresh').lastIndexOf(true) + 1)
      // Read here, not off the last snapshot: changes made just before a session ended may not be in one yet.
      const listed = await up.call('reverse_feature_list', { detail: 'brief' }).catch(() => null)
      const checked = [...events].reverse().find((e): e is JournalEvent<'validation.result'> => e.type === 'validation.result')
      return {
        features: listed?.features ?? listed ?? [],
        progress: events.filter((e): e is JournalEvent<'progress.reported'> => e.type === 'progress.reported').map((e) => e.data.message),
        // This run's own questions: an earlier run's were about a model that is gone.
        questions: events.filter((e): e is JournalEvent<'question.opened'> => e.type === 'question.opened').map((e) => `${e.data.question} → assumed: ${e.data.assumption}`),
        metrics: checked?.data.metrics ?? null,
      }
    }
    /** The part as the first session was given it (scan box, criteria, feature graph and plan), whatever this run's mode. */
    const partTask = async () => {
      const events = journal.events()
      const graphAt = events.findLastIndex((e) => e.type === 'analysis.created')
      const graph = events[graphAt] as JournalEvent<'analysis.created'> | undefined
      const plan = events.slice(graphAt + 1).findLast((e): e is JournalEvent<'plan.created'> => e.type === 'plan.created')
      // Read each time: the graph was made before any alignment, and a build from the scan again stands unaligned.
      const { pose, bounds } = await scanFrameOf(up)
      const posed = pose && bounds
      return agentTask(posed ? { ...info, bounds } : info, scan, graph ? { graph: posed ? poseGraph(graph.data.graph, pose, bounds) : graph.data.graph, posed: Boolean(posed), plan: plan?.data.plan ?? null, criteria: criteria(), edgeBreak: profileOf(cfg, live.profile).profile.edgeBreak, study: plan?.data.study ?? null, sheet: posed ? latestSheet(events, pose) : null } : undefined)
    }

    /** One agent session through the proxy; returns how it ended. A change of model or billing
     *  ends the agent's process right after a tool result (already in its conversation on disk)
     *  and carries the same conversation on in a new process, so the agent loses nothing. */
    const session = async (task: string) => {
      // Each conversation gets its own checkpoints before it is told to hand over.
      stall.since = 0
      const sessionTask = live.brief ? `${task}\n\n${briefText(live.brief)}` : task
      const seen = new Set<string>()
      const cwd = mkdtempSync(join(tmpdir(), 'eitri-agent-'))
      // The mock agent cannot carry a conversation on: it switches only between sessions.
      let id = o.agent === 'claude' ? randomUUID() : null
      /** start: the task; resume: the same conversation in a new process; renew: a fresh one, told what was done. */
      let next: 'start' | 'resume' | 'renew' = 'start'
      const differs = () => {
        const w = wanted()
        return w.model !== current.model || w.auth !== current.auth
      }
      try {
        for (;;) {
          const resume = next === 'resume'
          if (differs()) {
            current = wanted()
            journal.append('agent.switched', current)
            log(`agent now on ${current.model ?? 'the default model'}, ${current.auth}`)
          }
          if (!resume) proxy!.newSession()
          const swap = new AbortController()
          /** This conversation's context has grown by more than CONTEXT_RENEW_TOKENS since its first turn. */
          let long = false
          let firstContext: number | null = null
          /** This process's turns summed: a process ended early (renewed, switched, stopped) reports no total of its own. */
          const own = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, turns: 0, model: undefined as string | undefined }
          /** The turn not journalled yet: the stream gives a message's output tokens only at its end (message_delta);
           *  the usage on its first block counts 2 where the CLI's total said 134 (20 times short over 162 sessions). */
          let turn: { usage: AgentResult['usage']; model?: string; turn: number } | null = null
          const endTurn = (output?: number) => {
            if (!turn) return
            const usage = { ...turn.usage, ...(output === undefined ? {} : { output_tokens: output }) }
            used.tokens += weightedTokens(usage)
            for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const) own[k] += usage[k] ?? 0
            journal.append('usage.recorded', { usage, model: turn.model, turn: turn.turn })
            turn = null
          }
          const renewTask = next === 'renew' ? continuedTask(sessionTask, await soFar()) : null
          const agent = await runAgent({
            kind: o.agent,
            mcpConfigPath,
            systemPrompt: AGENT_SYSTEM_PROMPT,
            task: renewTask ?? (resume ? SWITCHED_TASK : sessionTask),
            cwd,
            transcriptPath: join(jobDir, `agent-${Date.now()}.jsonl`),
            auth: current.auth,
            model: current.model ?? undefined,
            effort: cfg.agent.effort ?? undefined,
            ...(id ? { session: { id, resume } } : {}),
            // The CLI's own limit backs up the proxy's budget, a few turns later so the agent can hand over.
            maxTurns: Math.max(1, budgets.maxAgentTurns - used.turns + 5),
            timeoutMs: Math.max(60_000, (budgets.maxWallClockMin + 2) * 60_000 - (Date.now() - started - pausedMs())),
            env: o.agentEnv,
            // The agent too is recorded, so a recovery after a crash ends it.
            onSpawn: (pid) => ownPids([...up.pids(), pid]),
            signal: AbortSignal.any([stop.signal, swap.signal]),
            isPaused: () => live.status === 'paused',
            onEvent: (event) => {
              // The safe point: a tool's result is written to the conversation before it is printed.
              const renew = long && !live.finished && !live.stopRequested
              if (id && event.type === 'user' && !stop.signal.aborted && (differs() || renew) && JSON.stringify(event.message?.content ?? '').includes('"tool_result"')) swap.abort()
              if (event.type === 'stream_event' && event.event?.type === 'message_delta') return endTurn(event.event.usage?.output_tokens)
              if (event.type !== 'assistant' || !event.message) return
              for (const c of event.message.content ?? []) if (c.type === 'text' && c.text?.trim()) journal.append('agent.message', { text: c.text })
              // One API message arrives as several events, one per content block, with the same id and usage.
              if (event.message.usage && event.message.id && !seen.has(event.message.id)) {
                // An agent that streams no message ends (the mock, an older CLI): the turn before is counted as it was given.
                endTurn()
                seen.add(event.message.id)
                used.turns++
                own.turns++
                own.model ??= event.message.model
                const context = contextTokens(event.message.usage)
                firstContext ??= context
                if (context - firstContext > CONTEXT_RENEW_TOKENS) long = true
                turn = { usage: event.message.usage, model: event.message.model, turn: used.turns }
              }
            },
          })
          endTurn()
          // Each process's total, billed to what it ran on.
          // Without the CLI's total, the turns it streamed, at the configured price: else the job's cost and the API
          // credit left read low (a bench job showed $0.87 for ~$4.80 spent).
          journal.append('usage.recorded', sessionTotal(agent, own, cfg.pricing))
          // Snapshots queued after the agent's last answer are done before anything else uses the app.
          await proxy!.settle()
          if (swap.signal.aborted && !stop.signal.aborted && !agent.timedOut) {
            next = long && !live.finished && !live.stopRequested ? 'renew' : 'resume'
            if (next === 'renew') {
              id = randomUUID()
              journal.append('progress.reported', { message: `the agent's conversation grew by ${CONTEXT_RENEW_TOKENS / 1000} k tokens of context: carried on in a fresh one` })
            }
            continue
          }
          journal.append('agent.ended', { ok: agent.ok, exitCode: agent.exitCode, timedOut: agent.timedOut, summary: agent.summary, turns: agent.turns })
          if (agent.creditExhausted) creditExhausted = true
          return agent
        }
      } finally {
        forgetSession(cwd)
      }
    }

    // Queued again with its model but no note to apply (its API credit ran out mid-build): the build is carried on.
    if (mode === 'correction' && !live.notes.some((n) => n.status === 'pending' || n.status === 'read')) task = continuedTask(await partTask(), await soFar())
    if (mode === 'fresh' && !recovering && o.agent === 'claude' && cfg.agent.study !== false && !live.stopRequested && !creditExhausted) {
      // The alignment, a step of its own: on one handle three runs set three different frames in two calls each,
      // unchecked, and every sketch and every number of the study hangs on the frame.
      journal.append('stage.started', { stage: 'align' })
      const planes = journal.events().findLast((e): e is JournalEvent<'analysis.created'> => e.type === 'analysis.created')?.data.graph.planes ?? []
      const square = async () => {
        const pose = await scanPoseOf(up)
        return pose ? axisShare(planes, pose.r) : null
      }
      proxy!.align(true)
      let datumsSet = await session(alignTask(task))
      let sq = await square()
      // Once more, told the numbers, when no frame was set or less than half the flat area sits on the axes.
      if ((!sq || (sq.pct !== null && sq.pct < ALIGN_MIN_PCT)) && !live.stopRequested && !creditExhausted && !overBudget()) {
        const said = sq
          ? `${sq.pct} % of the scan's flat area lies within 2° of a world axis in the frame you set; the largest faces off them: ${sq.off.map((p) => `${p.id} (${p.area} mm², ${p.deg}° off)`).join(', ')}. Set the datums again so that the faces meant square sit on the axes, or keep the frame if these lean by design and say so.`
          : 'No alignment was applied to the scan: set the datums (align_datum).'
        journal.append('progress.reported', { stage: 'align', message: sq ? `${sq.pct} % of the flat area sits on the axes: the alignment is looked at once more` : 'no alignment was set: asked once more' })
        datumsSet = await session(`${alignTask(task)}\n\nA first alignment session ended before yours. ${said}`)
        sq = await square()
      }
      proxy!.align(false)
      const datums = sq && datumsSet.ok ? datumsSet.summary.trim().slice(0, 2000) : null
      // Locked only when a frame stands: else the build sets its own, as it did before this step.
      if (sq) {
        proxy!.lockDatums()
        await saveAligned()
      }
      journal.append('stage.finished', { stage: 'align', ok: Boolean(sq), info: { ...(datums ? { datums } : {}), ...(sq ? { axisPct: sq.pct, off: sq.off } : {}) } })
      const retask = async () => {
        task = await partTask()
        if (split) split = { ...split, base: task }
      }

      // The study: an agent looks at the scan and measures it before anything is built, and what it writes goes to
      // every session after it (the plan is made blind, from a list of planes and cylinders; on a real handle it
      // described a flat plate with a boss the part does not have, and each run improvised its own construction).
      const t0 = Date.now()
      journal.append('stage.started', { stage: 'study' })
      // The readings an agent nearly always takes, taken once before it: on a real cap it made 75 measuring calls for
      // 8 that built, most of its time, and fitted the same sections again after each fresh conversation.
      let sheet: string | null = null
      const { pose, bounds } = await scanFrameOf(up)
      const graph = journal.events().findLast((e): e is JournalEvent<'analysis.created'> => e.type === 'analysis.created')?.data.graph
      if (sq && pose && bounds && graph && cfg.agent.sheet && !live.stopRequested && !creditExhausted && !overBudget()) {
        const taken = await takeSheet({ up, graph, pose, bounds, tolerance: criteria().tolerance, save: saveAligned, reopen })
        sheet = taken.sheet
        if (sheet) journal.append('sheet.created', { sheet, ms: Date.now() - t0, pose })
        journal.append('progress.reported', { stage: 'study', message: taken.message })
      }
      await retask()
      proxy!.study(true)
      const studied = await session(studyTask(task, datums, sheet !== null && task.includes(sheet))).finally(() => proxy!.study(false))
      const study = studied.summary.trim()
      // A study cut short (a stop, a budget, an error) says little: the build then goes by the plan alone.
      const told = studied.ok && study.length > 200
      if (told) {
        const last = journal.events().findLast((e): e is JournalEvent<'plan.created'> => e.type === 'plan.created')
        if (last) journal.append('plan.created', { plan: last.data.plan, by: 'study', ms: Date.now() - t0, study })
        await retask()
      } else journal.append('progress.reported', { stage: 'study', message: 'the study gave no account: building from the plan alone' })
      journal.append('stage.finished', { stage: 'study', ok: told })
    }
    journal.append('stage.started', { stage: 'build' })
    log(`agent (${o.agent}) modelling…`)
    // Stopped already (during the plan, or before a recovery): no agent is started only to be told to stop.
    /** A session, run once more, told so, when it left no solid body: 4 real runs ended so, the rest of the build on nothing. */
    const withBody = async (t: string) => {
      const s = await session(t)
      if (live.finished || live.stopRequested || creditExhausted || overBudget() || (await bodyCount(up)) > 0) return s
      journal.append('progress.reported', { stage: 'build', message: 'the session left no solid body: run once more' })
      return session(`${t}${NO_BODY_TASK}`)
    }
    /** The build: one session, or one per plan group, each told what the ones before did. */
    const build = async () => {
      if (!split) return withBody(task)
      let last: Awaited<ReturnType<typeof session>> | undefined
      for (let i = 0; i < split.plan.groups.length; i++) {
        const done = await soFar()
        journal.append('progress.reported', { stage: 'build', message: `session ${i + 1} of ${split.plan.groups.length}: ${split.plan.groups[i].name}` })
        const t = groupTask(split.base, split.plan, i, { ...done, summary: last?.summary ?? null })
        last = await (i === 0 ? withBody(t) : session(t))
        if (!last.ok || live.finished || live.stopRequested || creditExhausted || overBudget()) break
      }
      return last!
    }
    const agent = live.stopRequested || creditExhausted ? null : await build()
    handedOverOk = Boolean(agent?.ok) && live.finished !== null
    journal.append('stage.finished', { stage: 'build', ok: agent?.ok ?? false })
    log(agent ? `agent finished: ${agent.ok ? 'ok' : 'not ok'}, ${agent.turns} turns` : 'stopped before the agent started')

    // The key ran dry before anything was built: said so, not run through validate and export to read as the agent's failure.
    if (creditExhausted && (await bodyCount(up)) === 0) throw new Error('API credit exhausted before a solid was built: the job goes back to the queue.')
    // Validate, then correct: an agent pass on what is still short. (A numeric refit pass, no LLM, kept 0 of 42 tries on real jobs: gone.)
    journal.append('stage.started', { stage: 'validate' })
    let v = await check('final', 0, 'final-0')
    journal.append('stage.finished', { stage: 'validate', ok: v.met })
    let iteration = 0
    let correctionFailed = false
    /** The part modelled again from the scan, in a fresh conversation told what the first model got and missed; the
     *  better of the two stays open (the first reloaded from the project saved here). */
    const rebuild = async (first: typeof v) => {
      const kept = join(jobDir, 'rebuild', `first-${started}${PROJECT_EXT}`)
      mkdirSync(dirname(kept), { recursive: true })
      await saveProject(up, kept)
      const firstFinished = live.finished
      const lessons = await soFar()
      journal.append('progress.reported', { stage: 'correct', message: 'the corrections stopped gaining: the part is modelled again from the scan, the better of the two models kept' })
      log('corrections stalled: modelling the part again from the scan')
      if (aligned) {
        await loadProjectForModelling(up, aligned.project)
        // A tab lost from here on must not bring the first model back.
        aligned = { ...aligned, since: lastSnapshot() }
      } else await openScanForModelling(up, scan)
      // A part built again from the scan starts low: it is not held against the first model's best.
      stall.best = undefined
      const fix = await session(rebuildTask(await partTask(), lessons, first.failed, first.review, criteria(), aligned !== null))
      const second = await check('final', iteration, `final-${iteration}`)
      if (betterModel(second, first)) {
        handedOverOk = handedOverOk || (fix.ok && live.finished !== null)
        return second
      }
      await loadProjectForModelling(up, kept)
      // The report reads the last hand-over: the kept model's again.
      if (firstFinished && live.finished !== firstFinished) journal.append('agent.finished', firstFinished)
      journal.append('progress.reported', { stage: 'correct', message: `the first model measures better (${first.metrics.withinPct ?? '?'} % within, against ${second.metrics.withinPct ?? '?'} %): kept` })
      return first
    }
    // A pass that gained too little to be worth another (passGained) is followed, once and only in a run from the scan,
    // by a build from the scan again: on real jobs a fresh run gained up to 9 points of the share within where a third
    // correction pass gained none. After that, in a correction or recovery run (the person's notes are on this model),
    // or when only a place fails (an agent keeping a place on purpose keeps it), such a pass ends the corrections.
    let stalled = false
    let rebuilt = mode !== 'fresh'
    let stopped = false
    const mayGoOn = () => !v.met && v.review.bodies > 0 && !live.stopRequested && !creditExhausted && !correctionFailed && !stopped
    while (mayGoOn() && iteration < budgets.maxCorrectionIterations && !overBudget()) {
      // Far under the share within, a pass on what is off does not get there (23 real passes, 164 min, one part
      // passed): the part is built again from the scan at once, or, where it cannot be, left for review.
      if (v.failed.every((f) => f.criterion !== 'bodies' && f.criterion !== 'step' && f.criterion !== 'parts') && onlyExplainedLeft(v.review.places, v.metrics.explained, criteria().maxDeviation)) {
        stopped = true
        journal.append('progress.reported', { stage: 'correct', message: 'every place still off is one the agent explains (the scan is not the design there): no correction pass, the model is left for review' })
        break
      }
      if (!stalled && farFromLimit(v.metrics, criteria())) {
        if (rebuilt) {
          stopped = true
          journal.append('progress.reported', { stage: 'correct', message: `the share within is more than ${FAR_FROM_LIMIT_PCT} points under the limit: a correction pass would not reach it, the model is left for review` })
          break
        }
        stalled = true
      }
      iteration++
      journal.append('stage.started', { stage: 'correct' })
      try {
        const before = v
        if (stalled) {
          rebuilt = true
          stalled = false
          v = await rebuild(v)
        } else {
          log(`criteria not met: an agent pass on ${v.failed.map((f) => f.criterion).join(', ')}`)
          const fix = await session(structuralTask(await partTask(), v.failed, v.review, criteria()))
          handedOverOk = handedOverOk || (fix.ok && live.finished !== null)
          v = await check('final', iteration, `final-${iteration}`)
        }
        // Judged only where another pass could follow: past the budget, the budget is what ends them.
        if (!v.met && iteration < budgets.maxCorrectionIterations && !passGained(before.metrics, v.metrics, before.failed.map((f) => f.criterion))) {
          if (rebuilt || v.failed.every((f) => f.criterion === 'place')) {
            stopped = true
            journal.append('progress.reported', { stage: 'correct', message: 'the last pass gained too little to be worth another: corrections stop here' })
          } else stalled = true
        }
      } catch (e) {
        // The model built so far is still worth exporting for review: the corrections stop, the job goes on.
        correctionFailed = true
        journal.append('progress.reported', { stage: 'correct', message: `correction failed: ${e instanceof Error ? e.message : e}` })
      }
      journal.append('stage.finished', { stage: 'correct', ok: v.met, info: { iteration } })
    }
    if (mayGoOn() && iteration >= budgets.maxCorrectionIterations) journal.append('budget.exceeded', { what: 'corrections', used: iteration, limit: budgets.maxCorrectionIterations })
    await proxy.close()
    proxy = undefined

    // Export whatever was built, even when it falls short: a partial model is still worth reviewing.
    journal.append('stage.started', { stage: 'export' })
    if ((await bodyCount(up)) === 0) throw new Error('The agent built no solid body.')
    mkdirSync(outDir, { recursive: true })
    const step = await exportStep(up, join(outDir, `${stem}.step`), join(jobDir, 'export'))
    result.step = step.path
    result.project = await saveProject(up, join(outDir, `${stem}${PROJECT_EXT}`), join(jobDir, 'export'))
    journal.append('stage.finished', { stage: 'export', ok: true, info: { step: step.path, bytes: step.bytes, verify: step.verify } })
    // The STEP read back judged too: a deliverable that is not one valid solid fails, whatever the scan says.
    const verify = step.verify as { ok?: unknown; parts?: unknown; bodies?: unknown } | null
    if (verify && typeof verify === 'object') {
      const parts = typeof verify.parts === 'number' ? verify.parts : Array.isArray(verify.bodies) ? verify.bodies.length : undefined
      // A face the mesher fails on is a hole in the deliverable, whatever the read-back says.
      const metrics = { ...v.metrics, stepOk: verify.ok === true && (await meshFaults(up)).length === 0, ...(parts === undefined ? {} : { stepParts: parts }) }
      v = { ...v, metrics, ...evaluate(metrics, criteria()) }
      journal.append('validation.result', { metrics, met: v.met, failed: v.failed, profile: profileName(), criteria: criteria(), phase: 'final', iteration, byFeature: v.review.byFeature })
    }
    const ahead = bestCheckpoint as { n: number; met: boolean; metrics: Validation['metrics'] } | null
    if (ahead && betterModel(ahead, v) && passGained(v.metrics, ahead.metrics))
      journal.append('progress.reported', { stage: 'export', message: `checkpoint ${ahead.n} measured better than the model handed over (${ahead.metrics.withinPct ?? '?'} % within, against ${v.metrics.withinPct ?? '?'} %): it can be taken as the result in the window` })
    const hit = journal.events().find((e): e is JournalEvent<'budget.exceeded'> => e.type === 'budget.exceeded' && e.seq > (before.at(-1)?.seq ?? 0))
    const reason = live.accepted
      ? undefined
      : live.stopRequested
      ? 'stopped by the person'
      : creditExhausted
        ? 'credit exhausted'
        : !v.met
          ? `criteria not met: ${v.failed.map((f) => f.criterion).join(', ')}`
          : !handedOverOk
            ? 'the agent did not hand the model over'
            : hit
              ? `budget exhausted (${hit.data.what})`
              : undefined
    result.status = reason ? 'needs_review' : 'done'
    journal.append('job.finished', { status: result.status, step: result.step, project: result.project, durationMs: Date.now() - started, criteriaMet: v.met, ...(reason ? { reason: hit && !live.stopRequested && !reason.startsWith('budget') ? `${reason} (budget: ${hit.data.what})` : reason } : {}) })
    // Accepted during the run: approved as the person said, whatever the criteria (job.finished keeps their verdict).
    if (live.accepted) journal.append('job.approved', {})
    writeReport(journal.events(), outDir, stem, cfg)
    // After the report: a full disk or a file held open must not cost the job its end.
    if (result.status === 'done' || live.accepted) {
      try {
        pruneJob(journal, jobDir)
      } catch (e) {
        log(`not pruned: ${e instanceof Error ? e.message : e}`)
      }
    }
    log(`STEP written: ${step.path} (${step.bytes} bytes), status ${result.status}${reason ? ` (${reason})` : ''}`)
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
    // Ended already, its STEP written (the report or the approval threw after): said, not turned into a failure.
    if (live.status === 'done' || live.status === 'needs_review') log(`job ${live.status}, then: ${result.error}`)
    else if (mode !== 'recover' && CONNECTION_LOST.test(result.error) && !live.stopRequested && !creditExhausted) {
      // 6 of 47 real runs failed on the app's connection, not the part: carried on once from the last checkpoint.
      carryOn = true
      journal.append('progress.reported', { message: `the app's connection failed (${result.error}): carried on from the last checkpoint` })
      log(`connection lost: recovering from the last checkpoint`)
    } else {
      journal.append('job.failed', { error: result.error, durationMs: Date.now() - started })
      log(`failed: ${result.error}`)
    }
  } finally {
    // Here, not on the way to the export: a run that ran dry mostly ends by throwing (no body built).
    result.creditExhausted = creditExhausted
    clearTimeout(stopTimer)
    offStop()
    stopInbox()
    await proxy?.close()
    await up.close()
    // Tens of MB, and only this run could start from it.
    rmSync(join(jobDir, 'aligned'), { recursive: true, force: true })
    try {
      appendMetrics(o.root ?? REPO, runMetrics(journal.events(), before.at(-1)?.seq ?? 0, { jobId, scan, agent: o.agent, profile: profileName(), status: result.status, durationMs: Date.now() - started, appVersion, minWithinPct: criteria().minWithinPct }))
    } catch (e) {
      log(`metrics not written: ${e instanceof Error ? e.message : e}`)
    }
  }
  return carryOn ? execute(jobId, o, 'recover') : result
}
