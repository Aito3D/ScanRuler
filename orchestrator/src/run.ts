// SPDX-License-Identifier: AGPL-3.0-only
// One job, end to end: open the scan headless, let the agent model it through
// the proxy, export the STEP and the project. The journal and snapshots live in
// jobs/<jobId>/, the deliverables in outbox/<jobId>/. A job whose process died
// is recovered from its journal: its last saved project is reloaded and a new
// agent carries on from there.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { runAgent, type AuthMode } from './agent.ts'
import { Journal, applyEvent, jobState, type JournalEvent } from './journal.ts'
import type { RunMode } from '../../shared/src/journal.ts'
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
  correctionTask,
  saveProject,
  startUpstream,
} from './upstream-adapter/index.ts'

export interface RunOptions {
  agent: 'claude' | 'mock'
  auth: AuthMode
  model?: string
  maxTurns: number
  timeoutMin: number
  /** Where jobs/ and outbox/ are; the repository by default. */
  root?: string
  log?: (line: string) => void
  /** Extra environment for the agent process (tests). */
  agentEnv?: Record<string, string>
}

export interface RunResult {
  jobId: string
  jobDir: string
  outDir: string
  status: 'done' | 'needs_review' | 'failed'
  step?: string
  project?: string
  error?: string
}

const dirs = (root: string, jobId: string) => ({ jobDir: join(root, 'jobs', jobId), outDir: join(root, 'outbox', jobId) })

/** Creates a job for a scan, queued; returns its id. */
export function createJob(scanPath: string, root: string, source?: string): string {
  const scan = resolve(scanPath)
  if (!existsSync(scan)) throw new Error(`No such scan: ${scan}`)
  // A scan taken from the inbox folder is named after the file the person dropped.
  const stem = basename(source ?? scan, extname(source ?? scan)).replace(/[^\w.-]+/g, '_')
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
  let jobId = `${stamp}-${stem}`
  // Two scans of the same name in the same second.
  for (let n = 2; existsSync(join(root, 'jobs', jobId)); n++) jobId = `${stamp}-${stem}-${n}`
  new Journal(join(root, 'jobs', jobId, 'journal.jsonl')).append('job.created', { jobId, scan, units: 'mm', ...(source ? { source } : {}) })
  return jobId
}

/** Creates the job and runs it. */
export async function runJob(scanPath: string, o: RunOptions): Promise<RunResult> {
  return execute(createJob(scanPath, o.root ?? REPO), o, 'fresh')
}

/** Runs a queued job, in the mode it was queued for (from the scan, or a correction pass). */
export async function startQueuedJob(jobId: string, o: RunOptions): Promise<RunResult> {
  const state = jobState(new Journal(join(dirs(o.root ?? REPO, jobId).jobDir, 'journal.jsonl')).events())
  if (state.status !== 'queued') throw new Error(`Job ${jobId} is ${state.status}, not queued`)
  return execute(jobId, o, state.mode === 'correction' && state.lastResult ? 'correction' : 'fresh')
}

/** Picks up a job whose process died, from its journal. */
export async function recoverJob(jobId: string, o: RunOptions): Promise<RunResult> {
  const { jobDir } = dirs(o.root ?? REPO, jobId)
  const state = jobState(new Journal(join(jobDir, 'journal.jsonl')).events())
  if (!state.jobId) throw new Error(`No journal for job ${jobId} in ${jobDir}`)
  if (state.status !== 'running' && state.status !== 'paused') throw new Error(`Job ${jobId} already ended: ${state.status}`)
  killLeftovers(join(jobDir, 'runtime.json'))
  return execute(jobId, o, 'recover')
}

/** The headless Chrome and MCP server a killed orchestrator left running. */
function killLeftovers(runtimePath: string) {
  if (!existsSync(runtimePath)) return
  const { pids = [] } = JSON.parse(readFileSync(runtimePath, 'utf8')) as { pids?: number[] }
  for (const pid of pids) {
    try {
      // Only what we started: a pid since reused by something else is left alone.
      const comm = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' })
      if (/chrom|node/i.test(comm)) process.kill(pid, 'SIGKILL')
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

  log(`job ${jobId}: ${mode === 'recover' ? 'recovering' : mode === 'correction' ? 'correction pass' : 'starting'}`)
  if (!recovering) journal.append('job.started', { mode, attempt: state.attempts + 1 })
  const stopInbox = watchInbox(join(jobDir, 'inbox.jsonl'), journal, live)
  journal.append('stage.started', { stage: 'ingest' })
  const up = await startUpstream({ outDir: jobDir }).catch((e) => {
    stopInbox()
    throw e
  })
  writeFileSync(join(jobDir, 'runtime.json'), JSON.stringify({ pid: process.pid, pids: up.pids() }))
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined
  try {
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
      task = agentTask(info, scan)
      log(`scan open: ${info.triangles} triangles, size ${info.size} mm`)
    }
    journal.append('stage.finished', { stage: 'ingest', ok: true })

    const stop = new AbortController()
    // The agent was told to end; it gets a moment to say so, then it is ended.
    proxy = await startProxy({ up, journal, jobDir, live, instructions: up.instructions(), onStop: () => setTimeout(() => stop.abort(), 3000) })
    const mcpConfigPath = join(jobDir, 'agent-mcp.json')
    writeFileSync(mcpConfigPath, JSON.stringify(proxy.mcpConfig(), null, 2), { mode: 0o600 })
    journal.append('stage.started', { stage: 'build' })
    log(`agent (${o.agent}) modelling…`)
    const seen = new Set<string>()
    let turn = 0
    const agent = await runAgent({
      kind: o.agent,
      mcpConfigPath,
      systemPrompt: AGENT_SYSTEM_PROMPT,
      task,
      cwd: mkdtempSync(join(tmpdir(), 'eitri-agent-')),
      transcriptPath: join(jobDir, `agent-${Date.now()}.jsonl`),
      auth: o.auth,
      model: o.model,
      maxTurns: o.maxTurns,
      timeoutMs: o.timeoutMin * 60_000,
      env: o.agentEnv,
      signal: stop.signal,
      isPaused: () => live.status === 'paused',
      onEvent: (event) => {
        if (event.type !== 'assistant' || !event.message) return
        for (const c of event.message.content ?? []) if (c.type === 'text' && c.text?.trim()) journal.append('agent.message', { text: c.text })
        // One API message arrives as several events, one per content block, with the same id and usage.
        if (event.message.usage && event.message.id && !seen.has(event.message.id)) {
          seen.add(event.message.id)
          journal.append('usage.recorded', { usage: event.message.usage, model: event.message.model, turn: ++turn })
        }
      },
    })
    journal.append('agent.ended', { ok: agent.ok, exitCode: agent.exitCode, timedOut: agent.timedOut, summary: agent.summary, turns: agent.turns })
    journal.append('usage.recorded', { usage: agent.usage, model: agent.model, turn: agent.turns, total: true, costUsd: agent.costUsd })
    journal.append('stage.finished', { stage: 'build', ok: agent.ok })
    log(`agent finished: ${agent.ok ? 'ok' : 'not ok'}, ${agent.turns} turns`)
    await proxy.close()
    proxy = undefined

    // Export whatever was built, even after an agent error: a partial model is still worth reviewing.
    journal.append('stage.started', { stage: 'export' })
    if ((await bodyCount(up)) === 0) throw new Error('The agent built no solid body.')
    mkdirSync(outDir, { recursive: true })
    const step = await exportStep(up, join(outDir, `${stem}.step`))
    result.step = step.path
    result.project = await saveProject(up, join(outDir, `${stem}.scanruler`))
    journal.append('stage.finished', { stage: 'export', ok: true, info: { step: step.path, bytes: step.bytes, verify: step.verify } })
    const handedOver = live.finished !== null
    result.status = agent.ok && handedOver && !live.stopRequested ? 'done' : 'needs_review'
    const reason = live.stopRequested ? 'stopped by the person' : !handedOver ? 'the agent did not hand the model over' : !agent.ok ? 'the agent ended with an error' : undefined
    journal.append('job.finished', { status: result.status, step: result.step, project: result.project, durationMs: Date.now() - started, ...(reason ? { reason } : {}) })
    log(`STEP written: ${step.path} (${step.bytes} bytes), status ${result.status}`)
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
    journal.append('job.failed', { error: result.error, durationMs: Date.now() - started })
    log(`failed: ${result.error}`)
  } finally {
    stopInbox()
    await proxy?.close()
    await up.close()
  }
  return result
}
