// SPDX-License-Identifier: AGPL-3.0-only
// The one place that knows the upstream app: where its build and MCP server
// are, how a headless tab is paired, the tool names and the shape of their
// answers. Everything else in Eitri talks to upstream through this module.
import { existsSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import puppeteer, { type Browser } from 'puppeteer-core'

export const REPO = resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const MCP_BIN = join(REPO, 'mcp/bin/scanruler-mcp.js')
const DIST = join(REPO, 'dist')

/** The MCP server's name in the agent's config; Claude Code names its tools mcp__<name>__<tool>. */
export const AGENT_SERVER_NAME = 'scanruler'
export const AGENT_TOOL_PATTERN = `mcp__${AGENT_SERVER_NAME}`

/** Tool namespaces the agent is given (`--tools`): what scan-to-CAD needs.
 *  The full list is about 50 k tokens of schema per turn. */
const AGENT_NAMESPACES = 'scan,element,align,section,reverse,session,history,guide,view,workspace'

/** Preferences set before the app's first script, as a person who answered
 *  each question once would have them: the agent-data warning accepted, no
 *  STL units question (Eitri passes units), no support cards. */
const PAGE_PREFERENCES: Record<string, string> = {
  'scanruler.agentdataok': '1',
  'scanruler.askstlunits': '0',
  'scanruler.supportask': '0',
  'scanruler.supportcard': '0',
}

export class UpstreamError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function checkUpstreamBuilt(): void {
  const missing = [
    [join(DIST, 'index.html'), 'npm run build'],
    [join(REPO, 'mcp/node_modules/@modelcontextprotocol/sdk/package.json'), 'npm --prefix mcp ci'],
  ].filter(([path]) => !existsSync(path))
  if (missing.length) throw new Error(`Upstream is not built. In ${REPO} run: ${missing.map(([, cmd]) => cmd).join(' && ')}`)
}

export function findChrome(): string {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p))
  const found = candidates.find((p) => existsSync(p))
  if (!found) throw new Error('Chrome not found: set CHROME to its executable.')
  return found
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => done(port))
    })
  })

/** An MCP server entry as Claude Code's --mcp-config takes it. */
export interface McpServerEntry {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface Upstream {
  /** A tool call; throws UpstreamError on a refusal, waits out queued jobs. */
  call(tool: string, args?: Record<string, unknown>): Promise<any>
  /** The agent's own server: a copy of scanruler-mcp that relays through ours. */
  agentServer(): McpServerEntry
  close(): Promise<void>
}

/** Starts the upstream MCP server serving the built app, opens it in headless
 *  Chrome paired with that server, and waits for the tab. Every run gets its
 *  own port, token and config folder, so a ScanRuler a person has open on the
 *  default port is never touched. */
export async function startUpstream({ outDir }: { outDir: string }): Promise<Upstream> {
  checkUpstreamBuilt()
  const port = await freePort()
  const token = randomBytes(18).toString('base64url')
  const env = { SCANRULER_MCP_TOKEN: token, SCANRULER_MCP_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'eitri-mcp-')) }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_BIN, '--port', String(port), '--serve', DIST, '--out', outDir, '--no-update'],
    env: { ...(process.env as Record<string, string>), ...env },
    stderr: 'ignore',
  })
  const client = new Client({ name: 'eitri-orchestrator', version: '0.1.0' })
  await client.connect(transport)

  let browser: Browser | undefined
  const close = async () => {
    await browser?.close().catch(() => {})
    await client.close().catch(() => {})
  }
  try {
    browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--no-sandbox'], protocolTimeout: 900_000 })
    const page = await browser.newPage()
    await page.evaluateOnNewDocument((prefs: Record<string, string>) => {
      for (const [k, v] of Object.entries(prefs)) localStorage.setItem(k, v)
    }, PAGE_PREFERENCES)
    await page.goto(`http://127.0.0.1:${port}/#agent=${port}:${token}`, { waitUntil: 'networkidle0' })
    const call = makeCall(client)
    const waited = await call('scanruler_wait', { for: 'page', timeoutSeconds: 60 })
    if (!waited?.connected) throw new Error('The headless tab did not connect to the MCP server.')
    return {
      call,
      agentServer: () => ({
        command: process.execPath,
        args: [MCP_BIN, '--port', String(port), '--no-update', '--tools', AGENT_NAMESPACES],
        env,
      }),
      close,
    }
  } catch (e) {
    await close()
    throw e
  }
}

function makeCall(client: Client) {
  const once = async (tool: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 900_000 })) as {
      isError?: boolean
      content?: { type: string; text?: string }[]
    }
    const text = r.content?.find((c) => c.type === 'text')?.text ?? ''
    if (r.isError) {
      const code = /"code"\s*:\s*"(\w+)"/.exec(text)?.[1] ?? 'failed'
      throw new UpstreamError(code, `${tool}: ${text}`)
    }
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  return async (tool: string, args: Record<string, unknown> = {}) => {
    let answer = await once(tool, args)
    // A call still running at the server's answer limit comes back queued and runs on.
    while (answer?.queued && answer.job) {
      const waited = await once('scanruler_wait', { for: 'job', job: answer.job })
      if (waited?.state === 'running') continue
      answer = waited?.result ?? waited
    }
    return answer
  }
}

export interface ScanInfo {
  fileName: string
  vertices: number
  triangles: number
  bounds: { min: [number, number, number]; max: [number, number, number] }
  size: number
}

/** Opens the scan and switches to the Reverse engineer workspace, ready to model. */
export async function openScanForModelling(up: Upstream, path: string, units = 'mm'): Promise<ScanInfo> {
  const opened = await up.call('scan_open', { path, units, discard: true })
  await up.call('workspace_set', { workspace: 'reverse' })
  // The CAD kernel loads on first entry; modelling calls before it is up are refused busy.
  const deadline = Date.now() + 120_000
  for (;;) {
    const state = await up.call('session_state')
    if (!state?.busy) break
    if (Date.now() > deadline) throw new Error(`Upstream still busy after 2 min: ${state.busy}`)
    await new Promise((r) => setTimeout(r, 500))
  }
  return opened.scan as ScanInfo
}

export interface StepExport {
  path: string
  bytes: number
  verify: unknown
}

export async function exportStep(up: Upstream, path: string): Promise<StepExport> {
  const r = await up.call('reverse_export_step', { verify: true, path })
  return { path: r?.file?.path ?? path, bytes: r?.file?.size ?? 0, verify: r?.verify ?? r?.verified ?? null }
}

export async function saveProject(up: Upstream, path: string): Promise<string> {
  const r = await up.call('project_save', { path })
  return r?.file?.path ?? path
}

/** How many solid bodies the model has: zero means the agent built nothing to export. */
export async function bodyCount(up: Upstream): Promise<number> {
  const built = await up.call('reverse_build')
  return Array.isArray(built?.bodies) ? built.bodies.length : 0
}

/** The agent's system prompt: what upstream's own guides teach is not repeated, only pointed at. */
export const AGENT_SYSTEM_PROMPT = `You are Eitri's modelling agent. You turn a 3D scan into a parametric CAD model by driving a CAD app through its tools (the "scanruler" MCP server). Nobody is watching live and nobody will answer questions.

Rules:
- Start with guide_read { topic: ["model", "scan-to-cad"] } and follow those guides: they describe this app's workflow, tools and checks. Read model-reference sections only when you need a command's exact shape.
- The scan is already open in the Reverse engineer workspace. Do not open, close or reset anything, and do not export files: Eitri exports the STEP and the project when you finish.
- Never stop to ask. Where the scan is ambiguous, take the most probable reading, record it with reverse_note_add, and go on.
- Prefer few, batched calls (scanruler_batch) and compact answers (detail "none" or "brief"). Avoid pictures unless a number cannot tell you what you need.
- Iterate with reverse_body_review until its verdict is met or further changes stop helping.
- When done, reply with a short plain-text summary: features built, tolerance used, final review score, and the assumptions you made.`

export function agentTask(scan: ScanInfo, scanPath: string): string {
  const { min, max } = scan.bounds
  return `Model this scan as a solid part.
Scan: ${scanPath} (${scan.triangles} triangles, millimetres).
Bounding box: min [${min.join(', ')}], max [${max.join(', ')}].`
}
