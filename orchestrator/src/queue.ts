// SPDX-License-Identifier: AGPL-3.0-only
// The job queue behind `eitri serve`: scans dropped in inbox/ become jobs, run
// one at a time in queue order; the person reorders, cancels and re-queues from
// the pilot window. The order is kept in jobs/queue.json; everything else is
// read from the jobs' journals. The queue writes only to journals of jobs that
// are not running; a running job is reached through its own inbox file.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { appendRequest, parseRequest } from './inbox.ts'
import { Journal, jobState, readJournal, type JobState } from './journal.ts'
import { createJob, recoverJob, startQueuedJob, type RunOptions } from './run.ts'

export const SCAN_EXTENSIONS = ['.stl', '.ply', '.obj', '.3mf']
/** A file in the inbox is taken once its size has held still this long: a scan still being copied is left alone. */
const SETTLE_MS = 2000

export interface QueueOptions extends RunOptions {
  root: string
  inboxDir?: string
  pollMs?: number
}

const journalOf = (root: string, jobId: string) => join(root, 'jobs', jobId, 'journal.jsonl')

/** Every job on disk with its state, oldest first. */
export function readJobs(root: string): { jobId: string; state: JobState }[] {
  const dir = join(root, 'jobs')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((id) => /^[\w.-]+$/.test(id) && existsSync(journalOf(root, id)))
    .map((jobId) => ({ jobId, state: jobState(readJournal(journalOf(root, jobId))) }))
    .sort((a, b) => String(a.state.created).localeCompare(String(b.state.created)))
}

/** The queued jobs in run order: as the person arranged them, then the rest by age. */
export function queueOrder(saved: string[], jobs: { jobId: string; state: JobState }[]): string[] {
  const queued = jobs.filter((j) => j.state.status === 'queued').map((j) => j.jobId)
  const placed = saved.filter((id) => queued.includes(id))
  return [...placed, ...queued.filter((id) => !placed.includes(id))]
}

/** Files in the inbox ready to take: a scan's extension, not hidden, size settled. */
export function settledFiles(dir: string, seen: Map<string, { size: number; since: number }>, now = Date.now()): string[] {
  if (!existsSync(dir)) return []
  const ready: string[] = []
  const present = new Set<string>()
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.startsWith('.') || !SCAN_EXTENSIONS.includes(extname(name).toLowerCase())) continue
    const st = statSync(path, { throwIfNoEntry: false })
    if (!st?.isFile()) continue
    present.add(name)
    const was = seen.get(name)
    if (!was || was.size !== st.size) seen.set(name, { size: st.size, since: now })
    else if (st.size > 0 && now - was.since >= SETTLE_MS) ready.push(name)
  }
  for (const name of seen.keys()) if (!present.has(name)) seen.delete(name)
  return ready
}

export class Queue {
  private readonly o: QueueOptions
  private readonly orderPath: string
  private readonly inboxDir: string
  private readonly seen = new Map<string, { size: number; since: number }>()
  private stopped = false
  private wake: (() => void) | null = null
  private loopDone: Promise<void> | null = null
  private watcher: ReturnType<typeof setInterval> | null = null
  current: string | null = null

  constructor(o: QueueOptions) {
    this.o = o
    this.orderPath = join(o.root, 'jobs', 'queue.json')
    this.inboxDir = o.inboxDir ?? join(o.root, 'inbox')
  }

  private saved(): string[] {
    try {
      return (JSON.parse(readFileSync(this.orderPath, 'utf8')) as { order?: string[] }).order ?? []
    } catch {
      return []
    }
  }

  private save(order: string[]) {
    mkdirSync(join(this.o.root, 'jobs'), { recursive: true })
    writeFileSync(this.orderPath, JSON.stringify({ order }, null, 1))
  }

  order(): string[] {
    return queueOrder(this.saved(), readJobs(this.o.root))
  }

  private stateOf(jobId: string): JobState {
    if (!/^[\w.-]+$/.test(jobId) || !existsSync(journalOf(this.o.root, jobId))) throw new Error(`no job ${jobId}`)
    return jobState(readJournal(journalOf(this.o.root, jobId)))
  }

  /** Adds a scan as a queued job; returns its id. */
  add(scanPath: string, source?: string): string {
    const jobId = createJob(scanPath, this.o.root, source)
    this.o.log?.(`queued ${jobId}`)
    this.wake?.()
    return jobId
  }

  /** Moves a queued job to `to` in the run order (0 runs next). */
  move(jobId: string, to: number) {
    const order = this.order()
    const from = order.indexOf(jobId)
    if (from < 0) throw new Error(`${jobId} is not queued`)
    order.splice(from, 1)
    order.splice(Math.max(0, Math.min(order.length, to)), 0, jobId)
    this.save(order)
  }

  /** A queued job leaves the queue (failed, reason cancelled); a running one is stopped cleanly. */
  cancel(jobId: string) {
    const s = this.stateOf(jobId)
    if (s.status === 'queued') {
      new Journal(journalOf(this.o.root, jobId)).append('job.failed', { error: 'cancelled by the person', durationMs: 0 })
    } else if (s.status === 'running' || s.status === 'paused') {
      appendRequest(join(this.o.root, 'jobs', jobId, 'inbox.jsonl'), parseRequest({ type: 'stop' }))
    } else throw new Error(`${jobId} has ended already (${s.status})`)
  }

  /** An ended job back in the queue: a fresh run from the scan, or (correction) a
   *  pass on its last result, when the person left notes on it. */
  requeue(jobId: string, mode: 'fresh' | 'correction' = 'fresh', reason = 're-queued by the person') {
    const s = this.stateOf(jobId)
    if (s.status === 'queued' || s.status === 'running' || s.status === 'paused') throw new Error(`${jobId} is ${s.status}`)
    const m = mode === 'correction' && s.lastResult ? 'correction' : 'fresh'
    new Journal(journalOf(this.o.root, jobId)).append('job.queued', { reason, mode: m })
    this.wake?.()
  }

  /** Takes settled scans from the inbox folder: each moves to inbox/taken/ and becomes a job. */
  scanInbox() {
    for (const name of settledFiles(this.inboxDir, this.seen)) {
      const taken = join(this.inboxDir, 'taken')
      mkdirSync(taken, { recursive: true })
      const target = join(taken, `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')}-${name}`)
      renameSync(join(this.inboxDir, name), target)
      this.seen.delete(name)
      this.add(target, name)
    }
  }

  start() {
    mkdirSync(this.inboxDir, { recursive: true })
    this.watcher = setInterval(() => {
      try {
        this.scanInbox()
      } catch (e) {
        this.o.log?.(`inbox: ${e instanceof Error ? e.message : e}`)
      }
    }, this.o.pollMs ?? 1000)
    this.loopDone = this.loop()
  }

  /** Stops taking new jobs and waits for the one running to end. */
  async stop() {
    this.stopped = true
    if (this.watcher) clearInterval(this.watcher)
    this.wake?.()
    await this.loopDone
  }

  private async loop() {
    // Jobs a crash left running are picked up first, from their journals.
    const crashed = readJobs(this.o.root).filter((j) => j.state.status === 'running' || j.state.status === 'paused').map((j) => j.jobId)
    while (!this.stopped) {
      const recover = crashed.shift()
      const next = recover ?? this.order()[0]
      if (!next) {
        await new Promise<void>((done) => {
          this.wake = done
          setTimeout(done, this.o.pollMs ?? 1000)
        })
        this.wake = null
        continue
      }
      this.current = next
      try {
        const r = recover ? await recoverJob(next, this.o) : await startQueuedJob(next, this.o)
        this.o.log?.(`${next}: ${r.status}${r.error ? ` (${r.error})` : ''}`)
      } catch (e) {
        this.o.log?.(`${next}: could not run: ${e instanceof Error ? e.message : e}`)
        // A job that cannot even start must not block the queue.
        const s = jobState(readJournal(journalOf(this.o.root, next)))
        if (s.status === 'queued' || s.status === 'running') new Journal(journalOf(this.o.root, next)).append('job.failed', { error: e instanceof Error ? e.message : String(e), durationMs: 0 })
      }
      this.current = null
    }
  }
}
