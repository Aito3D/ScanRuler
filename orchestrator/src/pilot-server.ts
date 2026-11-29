// SPDX-License-Identifier: AGPL-3.0-only
// Serves the pilot window: the built pilot app, the jobs and their files, and
// each job's journal live over a WebSocket. It only reads what the job writes
// (the journal, the snapshots), tailing the journal file, so a person orbiting
// or scrubbing never touches the running job. Heavy work (the scan mesh, the
// deviation maps) is cached on disk and the deviation runs in a worker thread.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { closeSync, createReadStream, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { made, runningMeshTasks } from './mesh-worker.ts'
import { WebSocketServer, type WebSocket } from 'ws'
import { jobState, readJournal, type JournalEvent } from './journal.ts'
import { appendRequest, parseRequest } from './inbox.ts'

const PILOT_DIST = fileURLToPath(new URL('../../pilot/dist/', import.meta.url))
const TAIL_MS = 300
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' }
const JOB_ID = /^[\w.-]+$/
const BODY_MAX = 64 * 1024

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
}

/** What the window may ask of the queue, when `eitri serve` runs it. */
export interface QueueControl {
  order(): string[]
  move(jobId: string, to: number): void
  cancel(jobId: string): void
  requeue(jobId: string, mode?: 'fresh' | 'correction', reason?: string): void
  setProfile(jobId: string, profile: string): void
  resume(): void
  paused: string | null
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

export async function startPilotServer({
  root,
  port = 7420,
  queue,
  profiles = [],
  defaultProfile = null,
}: {
  root: string
  port?: number
  queue?: QueueControl
  profiles?: ProfileInfo[]
  defaultProfile?: string | null
}): Promise<PilotServer> {
  const jobsDir = join(root, 'jobs')
  const jobDir = (id: string) => (JOB_ID.test(id) ? join(jobsDir, id) : null)

  // shortcut: every journal is read on each list (the window asks every 3 s); cache by file size if jobs pile up.
  const listJobs = (): JobSummary[] => {
    const order = queue?.order() ?? []
    return (existsSync(jobsDir) ? readdirSync(jobsDir) : [])
      .filter((id) => JOB_ID.test(id) && existsSync(join(jobsDir, id, 'journal.jsonl')))
      .map((jobId) => {
        const events = readJournal(join(jobsDir, jobId, 'journal.jsonl'))
        const s = jobState(events)
        const metrics = events.filter((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created' && Boolean(e.data.metrics?.withinPct !== undefined)).at(-1)?.data.metrics
        const usage = events.filter((e): e is JournalEvent<'usage.recorded'> => e.type === 'usage.recorded' && Boolean(e.data.total))
        const at = order.indexOf(jobId)
        return {
          jobId,
          scan: s.scan,
          status: s.status,
          stage: s.stage,
          snapshots: s.snapshots,
          created: s.created,
          position: at >= 0 ? at : null,
          mode: s.mode,
          attempts: s.attempts,
          endReason: s.endReason,
          withinPct: metrics?.withinPct ?? null,
          tolerance: metrics?.tolerance ?? null,
          turns: usage.reduce((n, e) => n + e.data.turn, 0),
          criteriaMet: s.lastValidation?.phase === 'final' ? s.lastValidation.met : null,
          profile: s.profile,
          runStarted: s.runStarted,
          runEnded: s.runEnded,
          tokens: usage.reduce((n, e) => n + e.data.usage.input_tokens + e.data.usage.output_tokens + (e.data.usage.cache_read_input_tokens ?? 0) + (e.data.usage.cache_creation_input_tokens ?? 0), 0),
        }
      })
      .sort((a, b) => String(b.created).localeCompare(String(a.created)))
  }

  /** The scan as one indexed mesh, made once per job. */
  const scanMesh = (dir: string): Promise<string> => {
    const scanPath = jobState(readJournal(join(dir, 'journal.jsonl'))).scan
    if (!scanPath) throw new Error('job has no scan')
    return made(join(dir, 'scan-mesh.bin'), { kind: 'scan', scanPath })
  }

  /** A snapshot's deviation map: each scan vertex's signed distance to its model. */
  const deviation = async (dir: string, n: number): Promise<string | null> => {
    const event = readJournal(join(dir, 'journal.jsonl')).find((e): e is JournalEvent<'snapshot.created'> => e.type === 'snapshot.created' && e.data.n === n)
    if (!event?.data.model || !existsSync(event.data.model)) return null
    const scanMeshPath = await scanMesh(dir)
    return made(join(dir, 'snapshots', String(n), 'deviation.bin'), { kind: 'deviation', scanMeshPath, modelPath: event.data.model, pose: event.data.scanPose ?? null })
  }

  const send = (res: ServerResponse, status: number, body: string | Buffer, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(body)
  }
  const sendFile = (res: ServerResponse, path: string, type = 'application/octet-stream') => {
    res.writeHead(200, { 'content-type': type, 'content-length': statSync(path).size })
    createReadStream(path).pipe(res)
  }

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((done, fail) => {
      let size = 0
      const chunks: Buffer[] = []
      // Past the limit the rest is read and dropped, so the window still gets an answer.
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size <= BODY_MAX) chunks.push(c)
      })
      req.on('end', () => (size > BODY_MAX ? fail(new Error('body too large')) : done(Buffer.concat(chunks).toString('utf8'))))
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

  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const parts = url.pathname.split('/').filter(Boolean)
    if (!hostOk(req)) return send(res, 421, '{"error":"wrong host"}')
    try {
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'queue' && parts.length === 2) {
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        if (!queue) return send(res, 503, '{"error":"no queue: start Eitri with eitri serve"}')
        try {
          const body = JSON.parse(await readBody(req)) as { action?: string; jobId?: unknown; to?: unknown }
          const jobId = typeof body.jobId === 'string' && JOB_ID.test(body.jobId) ? body.jobId : null
          if (body.action === 'resume') {
            queue.resume()
            return send(res, 202, '{}')
          }
          if (!jobId) throw new Error('jobId')
          if (body.action === 'move' && Number.isInteger(body.to)) queue.move(jobId, body.to as number)
          else if (body.action === 'cancel') queue.cancel(jobId)
          else if (body.action === 'requeue') queue.requeue(jobId, 'fresh')
          else throw new Error('action: move (with to), cancel, requeue or resume')
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
        return send(res, 202, '{}')
      }
      if (req.method === 'POST') {
        const dir = parts[0] === 'api' && parts[1] === 'jobs' && parts[2] ? jobDir(parts[2]) : null
        if (!dir || !existsSync(dir) || parts.length !== 4 || (parts[3] !== 'notes' && parts[3] !== 'control')) return send(res, 404, '{"error":"not found"}')
        if (!writeOk(req)) return send(res, 403, '{"error":"send JSON from the pilot window"}')
        let request
        try {
          const body = JSON.parse(await readBody(req))
          request = parseRequest(parts[3] === 'notes' ? { ...body, type: 'note' } : body)
          if (parts[3] === 'control' && request.type === 'note') throw new Error('type: pause, resume or stop')
        } catch (e) {
          return send(res, 400, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
        }
        const status = jobState(readJournal(join(dir, 'journal.jsonl'))).status
        const live = status === 'running' || status === 'paused'
        if (request.type === 'profile') {
          if (!profiles.some((p) => p.name === request.profile)) return send(res, 400, JSON.stringify({ error: `no profile ${request.profile}` }))
          if (status === 'queued' && queue) queue.setProfile(parts[2], request.profile)
          else if (live) appendRequest(join(dir, 'inbox.jsonl'), request)
          else return send(res, 409, JSON.stringify({ error: `the job is ${status}` }))
          return send(res, 202, JSON.stringify({ rid: request.rid }))
        }
        if (request.type !== 'note' && !live) return send(res, 409, JSON.stringify({ error: `the job is ${status}` }))
        // A note on a queued job waits in its inbox for the run; one on a finished job re-queues it for a correction pass.
        const ended = !live && status !== 'queued'
        if (request.type === 'note' && ended && !queue) return send(res, 409, JSON.stringify({ error: `the job is ${status}; notes on a result need eitri serve` }))
        appendRequest(join(dir, 'inbox.jsonl'), request)
        if (request.type === 'note' && ended) queue!.requeue(parts[2], 'correction', 'notes on the result')
        return send(res, 202, JSON.stringify({ rid: request.rid }))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '{"error":"method not allowed"}')
      if (parts[0] === 'api') {
        if (parts[1] === 'jobs' && parts.length === 2) return send(res, 200, JSON.stringify(listJobs()))
        if (parts[1] === 'profiles' && parts.length === 2) return send(res, 200, JSON.stringify({ profiles, defaultProfile }))
        if (parts[1] === 'queue' && parts.length === 2) return send(res, 200, JSON.stringify({ serving: Boolean(queue), paused: queue?.paused ?? null }))
        if (parts[1] === 'jobs' && parts[3] === 'report.md' && parts.length === 4) {
          const report = (() => {
            const s = jobState(readJournal(join(jobsDir, parts[2], 'journal.jsonl')))
            return s.lastResult ? join(dirname(s.lastResult.step), 'report.md') : null
          })()
          return report && existsSync(report) ? sendFile(res, report, 'text/markdown; charset=utf-8') : send(res, 404, '{"error":"no report yet"}')
        }
        const dir = parts[1] === 'jobs' && parts[2] ? jobDir(parts[2]) : null
        if (!dir || !existsSync(dir)) return send(res, 404, '{"error":"no such job"}')
        if (parts[3] === 'scan.bin') return sendFile(res, await scanMesh(dir))
        if (parts[3] === 'snapshots' && /^\d+$/.test(parts[4] ?? '')) {
          const n = Number(parts[4])
          if (parts[5] === 'model.stl') {
            const path = join(dir, 'snapshots', String(n), 'model.stl')
            return existsSync(path) ? sendFile(res, path, 'model/stl') : send(res, 404, '{"error":"no model in this snapshot"}')
          }
          if (parts[5] === 'deviation.bin') {
            const path = await deviation(dir, n)
            return path ? sendFile(res, path) : send(res, 404, '{"error":"no model in this snapshot"}')
          }
        }
        return send(res, 404, '{"error":"not found"}')
      }
      // The pilot app; any other path is the app's own page.
      const file = normalize(join(PILOT_DIST, url.pathname === '/' ? 'index.html' : url.pathname))
      const inDist = file.startsWith(PILOT_DIST) || `${file}${sep}` === PILOT_DIST
      if (inDist && existsSync(file) && statSync(file).isFile()) return sendFile(res, file, TYPES[extname(file)] ?? 'application/octet-stream')
      const index = join(PILOT_DIST, 'index.html')
      if (existsSync(index)) return send(res, 200, readFileSync(index), TYPES['.html'])
      return send(res, 503, 'Pilot window not built: npm --prefix pilot ci && npm --prefix pilot run build', 'text/plain; charset=utf-8')
    } catch (e) {
      return send(res, 500, JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
    }
  })

  // /ws?job=<id>: the journal so far, then each new event as it is written.
  const wss = new WebSocketServer({ noServer: true })
  const pumps = new Set<() => void>()
  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const dir = url.pathname === '/ws' && hostOk(req) && (req.headers.origin === undefined || req.headers.origin === `http://${req.headers.host}`) ? jobDir(url.searchParams.get('job') ?? '') : null
    if (!dir || !existsSync(join(dir, 'journal.jsonl'))) return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => tail(ws, join(dir, 'journal.jsonl')))
  })

  const tail = (ws: WebSocket, path: string) => {
    let offset = 0
    let partial = ''
    const pump = () => {
      const size = statSync(path).size
      if (size <= offset) return
      const fd = openSync(path, 'r')
      const buf = Buffer.alloc(size - offset)
      readSync(fd, buf, 0, buf.length, offset)
      closeSync(fd)
      offset = size
      const lines = (partial + buf.toString('utf8')).split('\n')
      partial = lines.pop() ?? ''
      const events = lines.flatMap((l) => {
        try {
          return l.trim() ? [JSON.parse(l)] : []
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
      for (const c of wss.clients) c.close()
      await new Promise<void>((done) => http.close(() => done()))
      await Promise.allSettled(runningMeshTasks())
    },
  }
}
