// SPDX-License-Identifier: AGPL-3.0-only
// One job, end to end: open the scan headless, let the agent model it, export
// the STEP and the project. Outputs land in outbox/<jobId>/.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { runAgent, type AgentResult, type AuthMode } from './agent.ts'
import {
  AGENT_SERVER_NAME,
  AGENT_SYSTEM_PROMPT,
  REPO,
  agentTask,
  bodyCount,
  exportStep,
  openScanForModelling,
  saveProject,
  startUpstream,
} from './upstream-adapter/index.ts'

export interface RunOptions {
  agent: 'claude' | 'mock'
  auth: AuthMode
  model?: string
  maxTurns: number
  timeoutMin: number
  outbox?: string
  log?: (line: string) => void
}

export interface RunResult {
  jobId: string
  outDir: string
  status: 'done' | 'failed'
  step?: string
  project?: string
  agent?: AgentResult
  error?: string
  durationMs: number
}

export async function runJob(scanPath: string, o: RunOptions): Promise<RunResult> {
  const log = o.log ?? (() => {})
  const scan = resolve(scanPath)
  if (!existsSync(scan)) throw new Error(`No such scan: ${scan}`)
  const stem = basename(scan, extname(scan))
  const jobId = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')}-${stem.replace(/[^\w.-]+/g, '_')}`
  const outDir = join(o.outbox ?? join(REPO, 'outbox'), jobId)
  mkdirSync(outDir, { recursive: true })
  const started = Date.now()
  const result: RunResult = { jobId, outDir, status: 'failed', durationMs: 0 }

  log(`job ${jobId}: starting headless app`)
  const up = await startUpstream({ outDir })
  try {
    const info = await openScanForModelling(up, scan)
    log(`scan open: ${info.triangles} triangles, size ${info.size} mm`)

    const mcpConfigPath = join(outDir, 'agent-mcp.json')
    writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { [AGENT_SERVER_NAME]: up.agentServer() } }, null, 2))
    log(`agent (${o.agent}) modelling…`)
    result.agent = await runAgent({
      kind: o.agent,
      mcpConfigPath,
      systemPrompt: AGENT_SYSTEM_PROMPT,
      task: agentTask(info, scan),
      cwd: mkdtempSync(join(tmpdir(), 'eitri-agent-')),
      transcriptPath: join(outDir, 'agent.jsonl'),
      auth: o.auth,
      model: o.model,
      maxTurns: o.maxTurns,
      timeoutMs: o.timeoutMin * 60_000,
    })
    log(`agent finished: ${result.agent.ok ? 'ok' : 'not ok'}, ${result.agent.turns} turns`)

    // Export whatever was built, even after an agent error: a partial model is still worth reviewing.
    if ((await bodyCount(up)) === 0) throw new Error('The agent built no solid body.')
    const step = await exportStep(up, join(outDir, `${stem}.step`))
    result.step = step.path
    result.project = await saveProject(up, join(outDir, `${stem}.scanruler`))
    result.status = result.agent.ok && existsSync(step.path) ? 'done' : 'failed'
    log(`STEP written: ${step.path} (${step.bytes} bytes)`)
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
    log(`failed: ${result.error}`)
  } finally {
    await up.close()
    result.durationMs = Date.now() - started
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ scan, ...result }, null, 2))
  }
  return result
}
