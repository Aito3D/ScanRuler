// SPDX-License-Identifier: AGPL-3.0-only
// Runs the modelling agent as a child process: the installed Claude Code CLI
// (`claude -p`), or the mock agent. Both print stream-json lines; the last is
// the result with its usage. Credentials are never read or logged here beyond
// passing ANTHROPIC_API_KEY through in api_key mode.
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'
import { AGENT_TOOL_PATTERN, MCP_OUTPUT_TOKENS } from './proxy.ts'

export type AuthMode = 'subscription' | 'api_key'

export interface AgentOptions {
  kind: 'claude' | 'mock'
  mcpConfigPath: string
  systemPrompt: string
  task: string
  /** Working folder: outside the repo, so no project CLAUDE.md is picked up. */
  cwd: string
  transcriptPath: string
  auth: AuthMode
  model?: string
  /** The CLI's --effort level; its default when absent. */
  effort?: string
  maxTurns: number
  timeoutMs: number
  /** Added to the agent's environment. */
  env?: Record<string, string>
  /** Aborting ends the agent (a stop from the person). */
  signal?: AbortSignal
  /** While true, the wall-clock limit does not count: a paused job is waiting on the person. */
  isPaused?: () => boolean
  /** Each stream-json event as it arrives. */
  onEvent?: (event: any) => void
  /** The agent process's pid, once started. */
  onSpawn?: (pid: number) => void
  /** The conversation this process starts (`resume` false) or carries on, so the model or billing can change between processes. */
  session?: { id: string; resume: boolean }
}

export interface AgentResult {
  ok: boolean
  exitCode: number | null
  timedOut: boolean
  summary: string
  turns: number
  model?: string
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
  costUsd?: number
  /** The API key's credit ran out (api_key mode): the queue pauses or falls back. */
  creditExhausted: boolean
}

/** Tokens as they are billed: cache reads at a tenth. */
export const weightedTokens = (u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }) =>
  (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) / 10

/** How the API says an account has no credit left: its own words only, not any mention of billing (a part's brief, a tool's answer). */
export const CREDIT_EXHAUSTED = /credit balance is too low|insufficient (credit|balance)/i
/** How the CLI says the account's usage limit is reached ("You've hit your Fable limit · resets 2pm"): on real jobs it
 *  went unread, five sessions ended on it within 23 s and the job failed for want of a solid. */
export const USAGE_LIMIT = /you've hit your [\w. ]{0,30}limit/i
/** Whether an agent's error says nothing more can be paid for: a key without credit, or a usage limit under either billing. */
export const outOfQuota = (text: string, auth: AuthMode) => USAGE_LIMIT.test(text) || (auth === 'api_key' && CREDIT_EXHAUSTED.test(text))

/** How long a process told to end (SIGTERM) has before it is killed: a CLI stuck in a hook or a hung request ignores the polite signal. */
export const KILL_GRACE_MS = 10_000

/** Once a conversation's context has grown this much past its first turn, it is carried on in a fresh one from the
 *  journal: every turn rereads it all. Growth, not size: what a session starts with is fixed. 100 k renewed a job
 *  three times in 15 min (section pictures grow it fast), each time losing the agent's thread. */
export const CONTEXT_RENEW_TOKENS = 150_000
/** The context one API message was sent with. */
export const contextTokens = (u: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }) =>
  (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)

/** SIGTERM, then SIGKILL if the process is still there after the grace. */
export function endProcess(child: ChildProcess, graceMs = KILL_GRACE_MS) {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const kill = setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'), graceMs)
  kill.unref()
  child.once('close', () => clearTimeout(kill))
}

const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url))

/** Whether orchestrator/.env holds an API key, so jobs can run on API credits (the key itself never leaves this file). */
export const apiKeyConfigured = () => existsSync(ENV_FILE) && API_KEY.test(parseEnv(readFileSync(ENV_FILE, 'utf8')).ANTHROPIC_API_KEY ?? '')
/** What an Anthropic key looks like: anything else (a pasted command, a stray space) is not one. */
const API_KEY = /^sk-ant-[\w-]{20,}$/

/** The agent's environment for the auth mode. subscription: no API key, so the
 *  CLI uses this machine's Claude Code login. api_key: the key from orchestrator/.env. */
export function agentEnv(auth: AuthMode, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  delete env.ANTHROPIC_API_KEY
  if (auth === 'api_key') {
    const key = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, 'utf8')).ANTHROPIC_API_KEY : undefined
    if (!key) throw new Error('auth.mode api_key: ANTHROPIC_API_KEY missing from orchestrator/.env')
    env.ANTHROPIC_API_KEY = key
  }
  return env
}

export function claudeArgs(o: AgentOptions): string[] {
  return [
    '-p', o.task,
    // Partial messages: only a message's end (message_delta) says how many tokens it put out.
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--system-prompt', o.systemPrompt,
    '--mcp-config', o.mcpConfigPath, '--strict-mcp-config',
    // ToolSearch alone: with ENABLE_TOOL_SEARCH the MCP tools are listed by name and their schemas loaded when the
    // agent asks, which takes a turn's fixed context from ~126 k tokens to ~7 k (every turn rereads it).
    '--tools', 'ToolSearch',
    '--allowedTools', `${AGENT_TOOL_PATTERN} ToolSearch`,
    '--max-turns', String(o.maxTurns),
    ...(o.session ? (o.session.resume ? ['--resume', o.session.id] : ['--session-id', o.session.id]) : ['--no-session-persistence']),
    // --bare skips user hooks, plugins and CLAUDE.md but reads no OAuth login,
    // so subscription mode limits settings to the (empty) job folder instead.
    ...(o.auth === 'api_key' ? ['--bare'] : ['--setting-sources', 'local']),
    ...(o.model ? ['--model', o.model] : []),
    ...(o.effort ? ['--effort', o.effort] : []),
  ]
}

/** Removes what a session left in the CLI's folder: its cwd is a fresh temporary folder, so the whole project folder is its. */
export function forgetSession(cwd: string, env: NodeJS.ProcessEnv = process.env) {
  try {
    const project = realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-')
    rmSync(join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects', project), { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
  } catch {
    /* already gone */
  }
}

export interface PlannerOptions {
  systemPrompt: string
  input: string
  cwd: string
  auth: AuthMode
  model?: string
  timeoutMs: number
  /** May read the files of its folder (a picture put there for it), nothing else. */
  read?: boolean
}

/** One call with no tools and no MCP server: the planner. Returns its text and usage. */
export function runPlanner(o: PlannerOptions): Promise<{ text: string; usage: AgentResult['usage']; model?: string; costUsd?: number }> {
  const args = [
    '-p', o.input,
    '--output-format', 'json',
    '--system-prompt', o.systemPrompt,
    ...(o.read ? ['--tools', 'Read', '--allowedTools', 'Read'] : ['--tools', '']),
    '--strict-mcp-config',
    // A read takes a turn of its own before the answer.
    '--max-turns', o.read ? '3' : '1',
    '--no-session-persistence',
    ...(o.auth === 'api_key' ? ['--bare'] : ['--setting-sources', 'local']),
    ...(o.model ? ['--model', o.model] : []),
  ]
  return new Promise((done, fail) => {
    const child = spawn('claude', args, { cwd: o.cwd, env: agentEnv(o.auth), stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')))
    const timer = setTimeout(() => endProcess(child), o.timeoutMs)
    child.once('error', (e) => {
      clearTimeout(timer)
      fail(e)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      try {
        const r = JSON.parse(out)
        if (r.is_error) throw new Error(String(r.result ?? 'planner error'))
        done({ text: String(r.result ?? ''), usage: r.usage ?? { input_tokens: 0, output_tokens: 0 }, model: r.modelUsage ? Object.keys(r.modelUsage)[0] : undefined, costUsd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : undefined })
      } catch (e) {
        fail(new Error(`planner ended ${code}: ${e instanceof Error ? e.message : e}`))
      }
    })
  })
}

export function runAgent(o: AgentOptions): Promise<AgentResult> {
  const [command, args] =
    o.kind === 'mock'
      ? [process.execPath, [join(fileURLToPath(new URL('.', import.meta.url)), 'upstream-adapter/mock-agent.ts'), o.mcpConfigPath]]
      : ['claude', claudeArgs(o)]
  // A tool call held by a pause can wait for hours: the client must not give up on it.
  // An answer over the CLI's limit is written to a file the agent cannot read back: the proxy cuts answers to it.
  const child = spawn(command, args, { cwd: o.cwd, env: { ...agentEnv(o.auth), MCP_TOOL_TIMEOUT: String(24 * 3600_000), ENABLE_TOOL_SEARCH: 'true', MAX_MCP_OUTPUT_TOKENS: String(MCP_OUTPUT_TOKENS), ...o.env }, stdio: ['ignore', 'pipe', 'pipe'] })
  if (child.pid) o.onSpawn?.(child.pid)
  const transcript = createWriteStream(o.transcriptPath)
  // The transcript is a record only: a full disk loses it, not the run (an unhandled 'error' would end the process).
  transcript.on('error', () => {})
  let last: any = null
  let timedOut = false
  let pending = ''
  const onLine = (line: string) => {
    if (!line.trim()) return
    let event: any
    try {
      event = JSON.parse(line)
    } catch {
      /* not JSON: kept in the transcript only */
      return void transcript.write(`${line}\n`)
    }
    // Every text delta is a line: kept out of the transcript, which holds the whole messages anyway.
    if (event.type !== 'stream_event') transcript.write(`${line}\n`)
    if (event.type === 'result') last = event
    try {
      o.onEvent?.(event)
    } catch {
      /* a listener that threw must not end the read */
    }
  }
  child.stdout.on('data', (chunk: Buffer) => {
    const lines = (pending + chunk.toString('utf8')).split('\n')
    pending = lines.pop() ?? ''
    lines.forEach(onLine)
  })
  let stderrTail = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000)
    transcript.write(JSON.stringify({ type: 'stderr', text: chunk.toString('utf8') }) + '\n')
  })
  let active = 0
  const timer = setInterval(() => {
    if (!o.isPaused?.()) active += 1000
    if (active >= o.timeoutMs) {
      if (!timedOut) endProcess(child)
      timedOut = true
    }
  }, 1000)
  const abort = () => endProcess(child)
  if (o.signal?.aborted) abort()
  o.signal?.addEventListener('abort', abort, { once: true })
  return new Promise((done, fail) => {
    child.once('error', (e) => {
      clearInterval(timer)
      fail(e)
    })
    child.once('close', (exitCode) => {
      clearInterval(timer)
      o.signal?.removeEventListener('abort', abort)
      onLine(pending)
      transcript.end()
      done({
        ok: exitCode === 0 && !timedOut && last?.is_error === false,
        exitCode,
        timedOut,
        summary: String(last?.result ?? (timedOut ? 'Agent stopped: wall-clock limit.' : 'Agent ended without a result.')),
        turns: Number(last?.num_turns ?? 0),
        model: last?.model ?? (last?.modelUsage ? Object.keys(last.modelUsage)[0] : undefined),
        usage: last?.usage ?? { input_tokens: 0, output_tokens: 0 },
        costUsd: last?.total_cost_usd,
        // The result's text only when it is an error: otherwise it is the agent's own summary.
        creditExhausted: (last?.is_error === true && outOfQuota(String(last.result ?? ''), o.auth)) || outOfQuota(stderrTail, o.auth),
      })
    })
  })
}
