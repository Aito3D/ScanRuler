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
import type { Journal } from './journal.ts'
import type { Stage, Support } from '../../shared/src/journal.ts'
import { agentMayCall, agentTools, batchedTools, captureSnapshot, changesModel, type RawResult, type Upstream, type UpstreamTool } from './upstream-adapter/index.ts'

export const PROXY_SERVER_NAME = 'eitri'
/** Claude Code names an MCP server's tools mcp__<server>__<tool>; this allows them all. */
export const AGENT_TOOL_PATTERN = `mcp__${PROXY_SERVER_NAME}`

/** How much of a tool's answer the journal keeps; the agent always gets all of it. */
const JOURNAL_TEXT = 16_000
/** A snapshot saves the project at most this often, besides every checkpoint:
 *  a project holds the whole scan, so saving after every call is too heavy. */
const PROJECT_EVERY_MS = 60_000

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
    name: 'finish_job',
    description: 'Hand the finished model over, once, at the end. Eitri then exports the STEP and the project and writes the report from this.',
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
  close(): Promise<void>
}

export interface ProxyOptions {
  up: Upstream
  journal: Journal
  jobDir: string
  /** Journal state to continue numbering from, after a recovery. */
  lastToolId: number
  snapshots: number
  instructions?: string
}

export async function startProxy(o: ProxyOptions): Promise<Proxy> {
  const { up, journal } = o
  const upstreamTools = await up.tools()
  const byName = new Map<string, UpstreamTool>(upstreamTools.map((t) => [t.name, t]))
  const offered = [...agentTools(upstreamTools), ...OWN_TOOLS]
  let toolId = o.lastToolId
  let snapshotN = o.snapshots
  let lastProjectAt = 0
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
    const s = await captureSnapshot(up, dir, { saveProject })
    if (s.project) lastProjectAt = Date.now()
    journal.append('snapshot.created', { n, afterTool, dir, ...s })
    return s
  }

  const own = async (tool: string, args: Record<string, any>): Promise<RawResult> => {
    switch (tool) {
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
        return text(JSON.stringify({ saved: Boolean(s.project), metrics: s.metrics }))
      }
      case 'finish_job': {
        const features = Array.isArray(args.features) ? args.features.filter((f: any) => f && SUPPORT.includes(f.support)) : []
        const roundings = Array.isArray(args.roundings) ? args.roundings : []
        journal.append('agent.finished', { summary: String(args.summary ?? ''), features, roundings })
        return text('Handed over. Stop now: Eitri exports and writes the report.')
      }
    }
    return text(`Unknown tool ${tool}`, true)
  }

  const handle = (tool: string, args: Record<string, unknown>) =>
    serial(async (): Promise<RawResult> => {
      const id = ++toolId
      const started = Date.now()
      journal.append('tool.called', { id, tool, args, by: 'agent' })
      let result: RawResult
      const isOwn = OWN_TOOLS.some((t) => t.name === tool)
      const refused = isOwn ? [] : [tool, ...(tool === 'scanruler_batch' ? batchedTools(args) : [])].filter((t) => !agentMayCall(t))
      try {
        if (refused.length) result = text(`Not available in Eitri: ${refused.join(', ')}. Eitri opens the scan and writes every file itself.`, true)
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
      if (!isOwn && !refused.length && !result.isError && changesModel(tool, args, byName)) {
        await snapshot(tool, false).catch((e) => journal.append('progress.reported', { message: `snapshot failed: ${e instanceof Error ? e.message : e}` }))
      }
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
    mcpConfig: () => ({ mcpServers: { [PROXY_SERVER_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }),
    close: async () => {
      await queue
      await new Promise<void>((done) => http.close(() => done()))
    },
  }
}
