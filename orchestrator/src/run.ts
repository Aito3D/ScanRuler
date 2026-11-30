// SPDX-License-Identifier: AGPL-3.0-only
// One job, end to end: open the scan headless, let the agent model it through
// the proxy, export the STEP and the project. The journal and snapshots live in
// jobs/<jobId>/, the deliverables in outbox/<jobId>/. A job whose process died
// is recovered from its journal: its last saved project is reloaded and a new
// agent carries on from there.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { CREDIT_EXHAUSTED, forgetSession, runAgent, runPlanner, weightedTokens, type AuthMode } from './agent.ts'
import { loadConfig, profileOf, type Config } from './config.ts'
import { buildFeatureGraph } from './core/feature-graph.ts'
import { parsePlan, planFromGraph } from './core/plan.ts'
import { numericCorrection } from './correct.ts'
import { writeReport } from './report.ts'
import { validate } from './validate.ts'
import { appendMetrics, readPin, runMetrics } from './metrics.ts'
import type { BudgetHit } from './proxy.ts'
import { Journal, JOB_ID, applyEvent, jobState, readJournal, type JournalEvent } from './journal.ts'
import type { Criteria, Plan, RunMode } from '../../shared/src/journal.ts'
import { watchInbox } from './inbox.ts'
import { startProxy } from './proxy.ts'
import {
  AGENT_SYSTEM_PROMPT,
  REPO,
  agentTask,
  bodyCount,
  exportStep,
  loadProjectForModelling,
  openScanForModelling,
  recoveryTask,
  SWITCHED_TASK,
  correctionTask,
  structuralTask,
  PLANNER_SYSTEM_PROMPT,
  plannerInput,
  briefText,
  readScan,
  saveProject,
  startUpstream,
  agentDirOf,
  scanPoseOf,
  upstreamVersion,
  PROJECT_EXT,
} from './upstream-adapter/index.ts'

export interface RunOptions {
  agent: 'claude' | 'mock'
  auth: AuthMode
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
export async function runJob(scanPath: string, o: RunOptions & { profile?: string }): Promise<RunResult> {
  return execute(createJob(scanPath, o.root ?? REPO, undefined, o.profile, true), o, 'fresh')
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
    const { label: _label, ...c } = profileOf(cfg, live.profile).profile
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

  const check = async (phase: 'checkpoint' | 'final', iteration: number, label: string) => {
    // Results are cached by folder, and every run of the job validates: the run's start keeps them apart.
    // What the person asked for, in the part frame: the model may differ from the scan there.
    const pose = await scanPoseOf(up)
    const toPart = ([x, y, z]: number[]) => (pose ? [0, 1, 2].map((i) => pose.r[3 * i] * x + pose.r[3 * i + 1] * y + pose.r[3 * i + 2] * z + pose.t[i]) : [x, y, z])
    // Only what the agent says it applied: a note pending, read or declined excuses nothing yet.
    const asked = live.notes.filter((n) => n.status === 'applied')
    const excuses = {
      regions: asked.flatMap((n) => (n.anchor.kind === 'region' ? [n.anchor, ...(n.anchor.also ?? [])].map((p) => ({ point: toPart(p.point), radius: p.radius, why: `note: ${n.text}` })) : [])),
      features: asked.flatMap((n) => (n.anchor.kind === 'feature' ? [{ feature: n.anchor.feature, why: `note: ${n.text}` }] : [])),
      deliberate: live.finished?.deliberate ?? [],
    }
    const v = await validate(up, { jobDir, scanPath: scan, criteria: criteria(), label: `${started}-${label}`, excuses })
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
    if (recovering) {
      const from = state.lastProject
      const info = from ? await loadProjectForModelling(up, from.project) : await openScanForModelling(up, scan)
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
      const info = await loadProjectForModelling(up, state.lastResult!.project)
      task = correctionTask(info, scan, { summary: state.finished?.summary ?? null })
      log(`reloaded the last result for a correction pass`)
    } else {
      const info = await openScanForModelling(up, scan)
      log(`scan open: ${info.triangles} triangles, size ${info.size} mm`)
      journal.append('stage.finished', { stage: 'ingest', ok: true, info: { triangles: info.triangles, vertices: info.vertices, size: info.size } })

      // Analyze: the feature graph, no LLM.
      journal.append('stage.started', { stage: 'analyze' })
      const t0 = Date.now()
      const graph = buildFeatureGraph(await readScan(up, info))
      journal.append('analysis.created', { graph, ms: Date.now() - t0 })
      journal.append('stage.finished', { stage: 'analyze', ok: true, info: { planes: graph.planes.length, cylinders: graph.cylinders.length } })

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
            input: plannerInput(graph, criteria(), notes, live.brief),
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
        if (o.auth === 'api_key' && CREDIT_EXHAUSTED.test(e instanceof Error ? e.message : String(e))) creditExhausted = true
        // Without a plan the build agent plans for itself, as upstream's guides teach it.
        journal.append('stage.finished', { stage: 'plan', ok: false, info: { error: e instanceof Error ? e.message : String(e) } })
      }
      task = agentTask(info, scan, { graph, plan, criteria: criteria() })
    }
    if (mode !== 'fresh') journal.append('stage.finished', { stage: 'ingest', ok: true })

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
      instructions: up.instructions(),
      onStop: () => setTimeout(() => stop.abort(), 3000),
      tolerance: () => criteria().tolerance,
      overBudget,
      onBudget: (hit) => journal.append('budget.exceeded', hit),
      onCheckpoint: async (n) => {
        const v = await check('checkpoint', 0, `checkpoint-${n}`)
        return { met: v.met, metrics: v.metrics, failed: v.failed }
      },
    })
    const mcpConfigPath = join(jobDir, 'agent-mcp.json')
    writeFileSync(mcpConfigPath, JSON.stringify(proxy.mcpConfig(), null, 2), { mode: 0o600 })

    /** What the person wants the agent on now: the window's choice, else the defaults. */
    const wanted = () => ({ model: live.agentModel ?? o.model ?? cfg.agent.model ?? null, auth: o.authOverride?.() ?? live.agentAuth ?? o.defaultAuth?.() ?? o.auth })
    let current = { model: agentModel ?? null, auth: o.auth }

    /** One agent session through the proxy; returns how it ended. A change of model or billing
     *  ends the agent's process right after a tool result (already in its conversation on disk)
     *  and carries the same conversation on in a new process, so the agent loses nothing. */
    const session = async (task: string) => {
      const sessionTask = live.brief ? `${task}\n\n${briefText(live.brief)}` : task
      const seen = new Set<string>()
      const cwd = mkdtempSync(join(tmpdir(), 'eitri-agent-'))
      // The mock agent cannot carry a conversation on: it switches only between sessions.
      const id = o.agent === 'claude' ? randomUUID() : null
      const differs = () => {
        const w = wanted()
        return w.model !== current.model || w.auth !== current.auth
      }
      try {
        for (let resume = false; ; resume = true) {
          if (differs()) {
            current = wanted()
            journal.append('agent.switched', current)
            log(`agent now on ${current.model ?? 'the default model'}, ${current.auth}`)
          }
          if (!resume) proxy!.newSession()
          const swap = new AbortController()
          const agent = await runAgent({
            kind: o.agent,
            mcpConfigPath,
            systemPrompt: AGENT_SYSTEM_PROMPT,
            task: resume ? SWITCHED_TASK : sessionTask,
            cwd,
            transcriptPath: join(jobDir, `agent-${Date.now()}.jsonl`),
            auth: current.auth,
            model: current.model ?? undefined,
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
              if (id && event.type === 'user' && !stop.signal.aborted && differs() && JSON.stringify(event.message?.content ?? '').includes('"tool_result"')) swap.abort()
              if (event.type !== 'assistant' || !event.message) return
              for (const c of event.message.content ?? []) if (c.type === 'text' && c.text?.trim()) journal.append('agent.message', { text: c.text })
              // One API message arrives as several events, one per content block, with the same id and usage.
              if (event.message.usage && event.message.id && !seen.has(event.message.id)) {
                seen.add(event.message.id)
                used.turns++
                used.tokens += weightedTokens(event.message.usage)
                journal.append('usage.recorded', { usage: event.message.usage, model: event.message.model, turn: used.turns })
              }
            },
          })
          // Each process's total, billed to what it ran on.
          journal.append('usage.recorded', { usage: agent.usage, model: agent.model, turn: agent.turns, total: true, costUsd: agent.costUsd })
          if (swap.signal.aborted && !stop.signal.aborted && !agent.timedOut) continue
          journal.append('agent.ended', { ok: agent.ok, exitCode: agent.exitCode, timedOut: agent.timedOut, summary: agent.summary, turns: agent.turns })
          if (agent.creditExhausted) creditExhausted = true
          return agent
        }
      } finally {
        forgetSession(cwd)
      }
    }

    journal.append('stage.started', { stage: 'build' })
    log(`agent (${o.agent}) modelling…`)
    // Stopped already (during the plan, or before a recovery): no agent is started only to be told to stop.
    const agent = live.stopRequested || creditExhausted ? null : await session(task)
    handedOverOk = Boolean(agent?.ok) && live.finished !== null
    journal.append('stage.finished', { stage: 'build', ok: agent?.ok ?? false })
    log(agent ? `agent finished: ${agent.ok ? 'ok' : 'not ok'}, ${agent.turns} turns` : 'stopped before the agent started')

    // Validate, then correct: numbers first (no LLM), the LLM only for what numbers cannot fix.
    journal.append('stage.started', { stage: 'validate' })
    let v = await check('final', 0, 'final-0')
    journal.append('stage.finished', { stage: 'validate', ok: v.met })
    let iteration = 0
    let correctionFailed = false
    const mayGoOn = () => !v.met && v.review.bodies > 0 && !live.stopRequested && !creditExhausted && !correctionFailed
    while (mayGoOn() && iteration < budgets.maxCorrectionIterations) {
      iteration++
      journal.append('stage.started', { stage: 'correct' })
      let kept = 0
      try {
        kept = await numericCorrection(up, journal, v.review, criteria().tolerance)
        if (kept) v = await check('final', iteration, `final-${iteration}-numeric`)
        if (mayGoOn() && !overBudget()) {
          log(`criteria not met after numeric correction: an agent pass on ${v.failed.map((f) => f.criterion).join(', ')}`)
          const fix = await session(structuralTask(v.failed, v.review, criteria()))
          handedOverOk = handedOverOk || (fix.ok && live.finished !== null)
          v = await check('final', iteration, `final-${iteration}`)
        }
      } catch (e) {
        // The model built so far is still worth exporting for review: the corrections stop, the job goes on.
        correctionFailed = true
        journal.append('progress.reported', { stage: 'correct', message: `correction failed: ${e instanceof Error ? e.message : e}` })
      }
      journal.append('stage.finished', { stage: 'correct', ok: v.met, info: { iteration, kept } })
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
    journal.append('job.finished', { status: result.status, step: result.step, project: result.project, durationMs: Date.now() - started, ...(reason ? { reason: hit && !live.stopRequested && !reason.startsWith('budget') ? `${reason} (budget: ${hit.data.what})` : reason } : {}) })
    // Accepted during the run: approved as the person said, whatever the criteria (the report still shows them).
    if (live.accepted) journal.append('job.approved', {})
    writeReport(journal.events(), outDir, stem, cfg)
    log(`STEP written: ${step.path} (${step.bytes} bytes), status ${result.status}${reason ? ` (${reason})` : ''}`)
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
    // Ended already, its STEP written (the report or the approval threw after): said, not turned into a failure.
    if (live.status === 'done' || live.status === 'needs_review') log(`job ${live.status}, then: ${result.error}`)
    else {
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
    try {
      appendMetrics(o.root ?? REPO, runMetrics(journal.events(), before.at(-1)?.seq ?? 0, { jobId, scan, agent: o.agent, profile: profileName(), status: result.status, durationMs: Date.now() - started, appVersion }))
    } catch (e) {
      log(`metrics not written: ${e instanceof Error ? e.message : e}`)
    }
  }
  return result
}
