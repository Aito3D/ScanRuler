// SPDX-License-Identifier: AGPL-3.0-only
// The job queue behind `eitri serve`: scans dropped in inbox/ become jobs, run
// in queue order, up to queue.maxParallel at once; the person reorders, holds,
// cancels and re-queues from the pilot window. The order and the jobs on hold
// are kept in jobs/queue.json; everything else is
// read from the jobs' journals. The queue writes only to journals of jobs that
// are not running; a running job is reached through its own inbox file.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { appendRequest, parseRequest } from './inbox.ts'
import { cachedJobState, Journal, JOB_ID, jobState, journalOf, readJournal, type JobState, type JournalEvent } from './journal.ts'
import type { EventMap } from '../../shared/src/journal.ts'
import { keptSnapshots } from '../../shared/src/jobState.ts'
import { rebuildSnapshotProject } from './rebuild.ts'
import { createJob, jobOwner, recoverJob, startedAt, startQueuedJob, type RunOptions } from './run.ts'
import type { Config } from './config.ts'
import { readBilling } from './billing.ts'
import { pruneJob } from './prune.ts'

/** Why the queue is paused when the subscription's usage limit is reached, as the pilot window shows it. */
export const USAGE_LIMIT_PAUSE = 'usage limit reached'

/** Scans Eitri can measure (mesh.ts reads them for the deviation): no 3MF, which needs a DOM parser in Node. */
export const SCAN_EXTENSIONS = ['.stl', '.ply', '.obj']
/** A file in the inbox is taken once its size has held still this long: a scan still being copied is left alone. */
const SETTLE_MS = 2000

export interface QueueOptions extends RunOptions {
  root: string
  inboxDir?: string
  pollMs?: number
  config: Config
  /** Makes a snapshot's missing project again; the real one starts a headless app (tests pass their own). */
  rebuild?: (events: JournalEvent[], n: number) => Promise<string>
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: alive, someone else's.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Every job on disk with its state, oldest first. */
export function readJobs(root: string): { jobId: string; state: JobState }[] {
  const dir = join(root, 'jobs')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((id) => JOB_ID.test(id) && existsSync(journalOf(root, id)))
    .map((jobId) => ({ jobId, state: cachedJobState(journalOf(root, jobId)) }))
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

/** Whether an ended job holds notes still pending that were journalled after its last job.finished. */
export function notesAfterEnd(root: string, jobId: string): boolean {
  const events = readJournal(journalOf(root, jobId))
  const s = jobState(events)
  if ((s.status !== 'done' && s.status !== 'needs_review') || !s.lastResult) return false
  const end = events.findLast((e) => e.type === 'job.finished')?.seq ?? Infinity
  const pending = new Set(s.notes.filter((n) => n.status === 'pending').map((n) => n.noteId))
  return events.some((e) => e.type === 'note.created' && e.seq > end && pending.has((e as JournalEvent<'note.created'>).data.noteId))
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
  /** The jobs running now, each with its run. */
  private readonly running = new Map<string, Promise<void>>()
  /** Queued jobs the person put on hold: they keep their place and are skipped until released. */
  readonly held = new Set<string>()
  /** Set when the API key ran out of credit (auth.onCreditExhausted: pause_queue). */
  paused: string | null = null
  /** The subscription stands in for the key once its credit ran out (fallback_subscription), over every job's
   *  own choice, until the person resumes the queue or sees to the billing in the window. */
  authOverride: RunOptions['auth'] | null = null

  constructor(o: QueueOptions) {
    this.o = o
    this.orderPath = join(o.root, 'jobs', 'queue.json')
    this.inboxDir = o.inboxDir ?? join(o.root, 'inbox')
    const f = this.file()
    this.paused = f.paused
    for (const id of f.held) this.held.add(id)
  }

  get current(): string[] {
    return [...this.running.keys()]
  }

  /** Runs that hold a parallel slot: a paused one waits on the person, so it leaves its slot to the next job. */
  get busy(): number {
    return [...this.running.keys()].filter((id) => this.stateOf(id).status !== 'paused').length
  }

  /** Whether a new job may start. A paused run whose resume waits for a slot counts as holding one: the next
   *  slot that frees goes to it, not to a queued job that would starve it (it resumes when busy < max). */
  private slotFree(): boolean {
    const max = this.o.config.queue.maxParallel
    // running.size first: the journals are only read when every slot looks taken.
    if (this.running.size < max) return true
    const claimed = [...this.running.keys()].filter((id) => {
      const s = this.stateOf(id)
      return s.status !== 'paused' || s.resumeWaiting
    }).length
    return claimed < max
  }

  private file(): { order: string[]; paused: string | null; held: string[] } {
    try {
      const f = JSON.parse(readFileSync(this.orderPath, 'utf8')) as { order?: string[]; paused?: string | null; held?: string[] }
      return { order: f.order ?? [], paused: f.paused ?? null, held: f.held ?? [] }
    } catch {
      return { order: [], paused: null, held: [] }
    }
  }

  private saved(): string[] {
    return this.file().order
  }

  private save(order: string[], paused = this.paused) {
    mkdirSync(join(this.o.root, 'jobs'), { recursive: true })
    // Whole or not at all: a crash mid-write would lose the order and the holds.
    writeFileSync(`${this.orderPath}.tmp`, JSON.stringify({ order, paused, held: [...this.held] }, null, 1))
    renameSync(`${this.orderPath}.tmp`, this.orderPath)
  }

  /** A queued job waits, keeping its place, until released. */
  hold(jobId: string) {
    const s = this.stateOf(jobId)
    if (s.status !== 'queued') throw new Error(`${jobId} is ${s.status}: only a queued job is put on hold`)
    this.held.add(jobId)
    this.save(this.order())
  }

  release(jobId: string) {
    this.held.delete(jobId)
    this.save(this.order())
    this.wake?.()
  }

  /** The queue picks no new job until resumed (a run in progress goes on). */
  pause(reason: string) {
    this.paused = reason
    this.save(this.order())
  }

  resume() {
    this.paused = null
    this.authOverride = null
    this.save(this.order())
    this.wake?.()
  }

  /** The tolerance profile a job that is not running will be judged by. */
  /** `rid`, the window's id for the request, is journalled so the window knows its change is in. */
  setProfile(jobId: string, profile: string, rid?: string) {
    if (!this.o.config.profiles[profile]) throw new Error(`no profile ${profile}`)
    const s = this.stateOf(jobId)
    if (s.status === 'running' || s.status === 'paused') appendRequest(join(this.o.root, 'jobs', jobId, 'inbox.jsonl'), parseRequest({ type: 'profile', profile, rid }))
    else new Journal(journalOf(this.o.root, jobId)).append('job.profile_set', { profile, ...(rid ? { rid } : {}) })
  }

  /** The model and billing a job takes; null: the default. A running job switches at its agent's next safe point. */
  setAgent(jobId: string, model: string | null, auth: 'subscription' | 'api_key' | null, rid?: string) {
    const s = this.stateOf(jobId)
    if (s.status === 'running' || s.status === 'paused') return appendRequest(join(this.o.root, 'jobs', jobId, 'inbox.jsonl'), parseRequest({ type: 'agent', model, auth, rid }))
    new Journal(journalOf(this.o.root, jobId)).append('job.agent_set', { model, auth, ...(rid ? { rid } : {}) })
  }

  /** The brief a job that is not running takes into its next run; empty clears it. */
  setBrief(jobId: string, text: string, rid?: string) {
    const s = this.stateOf(jobId)
    if (s.status === 'running' || s.status === 'paused') throw new Error(`${jobId} is ${s.status}: its run keeps its brief; leave a note instead`)
    new Journal(journalOf(this.o.root, jobId)).append('job.brief_set', { text, ...(rid ? { rid } : {}) })
  }

  /** A result that needed review, found good by the person: the job is done. */
  approve(jobId: string, rid?: string) {
    const s = this.stateOf(jobId)
    if (s.status !== 'needs_review') throw new Error(`${jobId} is ${s.status}: only a result that needs review is approved`)
    const journal = new Journal(journalOf(this.o.root, jobId))
    journal.append('job.approved', rid ? { rid } : {})
    try {
      pruneJob(journal, dirname(journal.path))
    } catch (e) {
      this.o.log?.(`${jobId}: not pruned: ${e instanceof Error ? e.message : e}`)
    }
  }

  /** An earlier snapshot taken as the result of an ended job (the agent went past the good part): its STEP and
   *  project become the result, a correction pass starts from it, and the job is done. A snapshot whose project
   *  was not kept has it made again first (rebuild.ts). */
  async choose(jobId: string, n: number, rid?: string) {
    const endedOnly = () => {
      const s = this.stateOf(jobId)
      if (s.status === 'running' || s.status === 'paused') throw new Error(`${jobId} is ${s.status}: stop it first, then choose its result`)
      if (s.status === 'queued') throw new Error(`${jobId} has not run`)
    }
    endedOnly()
    const journal = new Journal(journalOf(this.o.root, jobId))
    const snap = keptSnapshots(journal.events()).find((e) => e.data.n === n)
    if (!snap) throw new Error(`no snapshot ${n}`)
    const { step } = snap.data
    if (!step || !existsSync(step)) throw new Error(`snapshot ${n} has no STEP saved: it cannot be the result`)
    let project = snap.data.project
    if (!project || !existsSync(project)) {
      project = await (this.o.rebuild ?? rebuildSnapshotProject)(journal.events(), n)
      // The rebuild takes a while: the job may have been queued or started meanwhile.
      endedOnly()
    }
    // The history past the good part goes: its snapshots leave the timeline and their folders are deleted.
    const later = keptSnapshots(journal.events()).filter((e) => e.data.n > n)
    journal.append('job.result_chosen', { n, step, project, dropped: later.map((e) => e.data.n), ...(rid ? { rid } : {}) })
    journal.append('job.approved', {})
    const own = join(dirname(journalOf(this.o.root, jobId)), 'snapshots') + sep
    for (const e of later) if (resolve(e.data.dir).startsWith(own)) rmSync(e.data.dir, { recursive: true, force: true })
    try {
      pruneJob(journal, dirname(journal.path))
    } catch (e) {
      this.o.log?.(`${jobId}: not pruned: ${e instanceof Error ? e.message : e}`)
    }
  }

  order(): string[] {
    return queueOrder(this.saved(), readJobs(this.o.root))
  }

  private stateOf(jobId: string): JobState {
    if (!JOB_ID.test(jobId) || !existsSync(journalOf(this.o.root, jobId))) throw new Error(`no job ${jobId}`)
    return cachedJobState(journalOf(this.o.root, jobId))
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
      // A finished job queued for a correction keeps its result: cancelling the pass must not turn it into a failure.
      if (s.lastResult && s.beforeQueued) new Journal(journalOf(this.o.root, jobId)).append('job.unqueued', { reason: 'cancelled by the person' })
      else new Journal(journalOf(this.o.root, jobId)).append('job.failed', { error: 'cancelled by the person', durationMs: 0 })
      if (this.held.delete(jobId)) this.save(this.order())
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
    if (this.held.delete(jobId)) this.save(this.order())
    this.wake?.()
  }

  /** The job modelled again from its scan, from scratch, with the settings the person changed. An ended job is queued
   *  at once; a running or paused one is stopped first (what it built is exported for review) and queued once its run
   *  has ended. The settings wait in the journal until then: a running job would take a new model mid-run. */
  restart(jobId: string, settings: EventMap['job.restart_requested'] = {}) {
    const s = this.stateOf(jobId)
    if (s.status === 'queued') throw new Error(`${jobId} is queued already`)
    if (s.status !== 'running' && s.status !== 'paused') return this.applyRestart(jobId, settings)
    const dir = join(this.o.root, 'jobs', jobId)
    if (!this.running.has(jobId) && jobOwner(dir)) throw new Error(`${jobId} is run by another process (eitri run): stop it there`)
    new Journal(journalOf(this.o.root, jobId)).append('job.restart_requested', settings)
    if (this.running.has(jobId)) return appendRequest(join(dir, 'inbox.jsonl'), parseRequest({ type: 'stop' }))
    // Paused with no process (a serve restarted under it): there is no run to stop, it ends here.
    new Journal(journalOf(this.o.root, jobId)).append('job.failed', { error: 'stopped to start again from the scan', durationMs: 0 })
    this.applyRestart(jobId, settings)
  }

  private applyRestart(jobId: string, b: EventMap['job.restart_requested']) {
    if (b.profile !== undefined) this.setProfile(jobId, b.profile)
    if (b.agentSet) this.setAgent(jobId, b.model ?? null, b.auth ?? null)
    if (b.brief !== undefined) this.setBrief(jobId, b.brief.trim())
    this.requeue(jobId, 'fresh', 'started again from the scan by the person')
  }

  /** Deletes an ended job for good: its journal and snapshots, its deliverables,
   *  and the copy of its scan the inbox took (a scan given by path is not ours to delete). */
  remove(jobId: string) {
    const s = this.stateOf(jobId)
    if (s.status === 'queued' || s.status === 'running' || s.status === 'paused') throw new Error(`${jobId} is ${s.status}: cancel it first`)
    // Two jobs can name one taken scan (eitri run on a file of inbox/taken): it goes with the last of them.
    const shared = readJobs(this.o.root).some((j) => j.jobId !== jobId && j.state.scan && s.scan && resolve(j.state.scan) === resolve(s.scan))
    if (s.scan && !shared && dirname(resolve(s.scan)) === resolve(this.inboxDir, 'taken')) rmSync(s.scan, { force: true })
    rmSync(join(this.o.root, 'outbox', jobId), { recursive: true, force: true })
    rmSync(join(this.o.root, 'jobs', jobId), { recursive: true, force: true })
    if (this.held.delete(jobId)) this.save(this.order())
    this.o.log?.(`deleted ${jobId}`)
  }

  /** Where a scan named `name` is kept once taken: inbox/taken/<time>-<name>, reserved as an empty file
   *  so two scans of one name in the same second (dropped, or sent from two windows) never share it. */
  takenPath(name: string): string {
    const taken = join(this.inboxDir, 'taken')
    mkdirSync(taken, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
    for (let n = 1; ; n++) {
      const path = join(taken, n === 1 ? `${stamp}-${name}` : `${stamp}-${n}-${name}`)
      try {
        writeFileSync(path, '', { flag: 'wx' })
        return path
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    }
  }

  /** Takes settled scans from the inbox folder: each moves to inbox/taken/ and becomes a job. */
  scanInbox() {
    for (const name of settledFiles(this.inboxDir, this.seen)) {
      const target = this.takenPath(name)
      renameSync(join(this.inboxDir, name), target)
      this.seen.delete(name)
      this.add(target, name)
    }
  }

  /** jobs/serve.lock holds the pid of the queue that owns the jobs: a second one would recover the same jobs,
   *  kill the first one's ScanRuler on the way and run past maxParallel. */
  private lock(retry = true) {
    const path = join(this.o.root, 'jobs', 'serve.lock')
    mkdirSync(dirname(path), { recursive: true })
    try {
      // wx: of two serves starting together, only one creates the file.
      return writeFileSync(path, `${process.pid} ${startedAt(process.pid) ?? ''}`, { flag: 'wx' })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    const [id, ...start] = readFileSync(path, 'utf8').trim().split(' ')
    const pid = Number(id)
    if (pid === process.pid) return
    // The start time tells a serve still running from another process given its pid after a reboot (no time: a lock written before this).
    if (pid && alive(pid) && (!start.length || startedAt(pid) === start.join(' '))) throw new Error(`another eitri serve (pid ${pid}) runs these jobs (jobs/serve.lock); stop it first`)
    // A stale lock, left by a serve that died: written over by a rename (removing it first could remove the lock
    // another serve took in between), then read back: of two serves doing this together, the last rename wins.
    if (!retry) throw new Error('jobs/serve.lock: another eitri serve took it just now')
    writeFileSync(`${path}.${process.pid}`, `${process.pid} ${startedAt(process.pid) ?? ''}`)
    renameSync(`${path}.${process.pid}`, path)
    this.lock(false)
  }

  /** What a crash left in inbox/taken/ that no job took: names reserved empty, uploads cut short (.part). */
  private sweepTaken() {
    const taken = join(this.inboxDir, 'taken')
    if (!existsSync(taken)) return
    const named = new Set(readJobs(this.o.root).map((j) => j.state.scan && resolve(j.state.scan)))
    for (const name of readdirSync(taken)) {
      const path = join(taken, name)
      const st = statSync(path, { throwIfNoEntry: false })
      if (st?.isFile() && (st.size === 0 || name.endsWith('.part')) && !named.has(resolve(path))) rmSync(path, { force: true })
    }
  }

  start() {
    this.lock()
    // After the lock: no other serve is taking a scan into the folder now.
    this.sweepTaken()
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

  /** Stops taking new jobs and waits for those running to end; paused runs are not waited for (they may wait on
   *  the person for days): their journals have no end, so the next serve recovers them, still paused. */
  async stop() {
    this.stopped = true
    if (this.watcher) clearInterval(this.watcher)
    this.wake?.()
    await this.loopDone
    rmSync(join(this.o.root, 'jobs', 'serve.lock'), { force: true })
  }

  private async loop() {
    // Jobs a crash left running are picked up first, from their journals; not one another process (an eitri run) still runs.
    const crashed = readJobs(this.o.root)
      .filter((j) => (j.state.status === 'running' || j.state.status === 'paused') && !jobOwner(join(this.o.root, 'jobs', j.jobId)))
      .map((j) => j.jobId)
    while (!this.stopped) {
      // Read each time: the settings page changes maxParallel while the queue runs.
      let recover: string | undefined
      let next: string | undefined
      try {
        const free = this.slotFree()
        recover = free ? crashed.shift() : undefined
        // Ended or queued again since this serve started (a restart asked while it waited): nothing to recover.
        if (recover && !['running', 'paused'].includes(this.stateOf(recover).status)) recover = undefined
        // A job just started is still queued in its journal until its run writes job.started: running keeps it from starting twice.
        // Nor one an `eitri run` owns: it is queued in its journal only until that process writes job.started.
        next = recover ?? (free ? this.order().find((id) => this.billable(id) && !this.running.has(id) && !this.held.has(id) && !jobOwner(join(this.o.root, 'jobs', id))) : undefined)
      } catch (e) {
        // A job folder removed by hand under a running job: said, not an unhandled rejection that ends serve and its runs.
        this.o.log?.(`queue: ${e instanceof Error ? e.message : e}`)
      }
      if (!next) {
        await new Promise<void>((done) => {
          this.wake = done
          setTimeout(done, this.o.pollMs ?? 1000)
        })
        this.wake = null
        continue
      }
      this.running.set(
        next,
        this.runOne(next, Boolean(recover)).finally(() => {
          this.running.delete(next)
          this.wake?.()
        }),
      )
    }
    while (this.busy > 0) await Promise.race([...this.running.values(), new Promise((r) => setTimeout(r, this.o.pollMs ?? 1000))])
  }

  /** A restart asked during the run, done now that it has ended; whether there was one. */
  private restartIfAsked(jobId: string): boolean {
    const s = this.stateOf(jobId)
    if (!s.restartRequested || s.status === 'running' || s.status === 'paused' || s.status === 'queued') return false
    try {
      this.applyRestart(jobId, s.restartRequested)
    } catch (e) {
      this.o.log?.(`${jobId}: could not start again: ${e instanceof Error ? e.message : e}`)
    }
    return true
  }

  /** The pause is the API key's (its credit ran out): a job billed to the subscription needs none, so it still starts,
   *  unless it is the subscription's own limit that was reached. */
  private billable(id: string) {
    return !this.paused || (this.paused !== USAGE_LIMIT_PAUSE && (this.stateOf(id).agentAuth ?? this.defaultAuth()) === 'subscription')
  }

  /** The billing a job that chose none takes now: the window's choice, else the config's. */
  defaultAuth() {
    return readBilling(this.o.root).defaultAuth ?? this.o.config.auth.queueMode ?? this.o.config.auth.mode
  }

  private async runOne(next: string, recover: boolean) {
    // The credit fallback wins over the job's own choice: a key run dry cannot pay for it.
    const authOverride = () => this.authOverride
    const defaultAuth = () => this.defaultAuth()
    const auth = this.authOverride ?? this.stateOf(next).agentAuth ?? defaultAuth()
    // A paused job resumes only into a free slot (it waits, paused, for one): resuming never runs past maxParallel.
    const mayResume = () => this.busy < this.o.config.queue.maxParallel
    try {
      const r = recover ? await recoverJob(next, { ...this.o, auth, defaultAuth, authOverride, mayResume }) : await startQueuedJob(next, { ...this.o, auth, defaultAuth, authOverride, mayResume })
      this.o.log?.(`${next}: ${r.status}${r.error ? ` (${r.error})` : ''}`)
      if (r.creditExhausted) {
        // The job goes back to the front: it is not the part's fault the key ran dry. A correction pass stays one,
        // and a run that exported a model carries on from it (a real job paid 158 turns, then started over from the scan).
        // On the subscription there is nothing to fall back to: its usage limit pauses the queue for every job.
        const why = (this.authOverride ?? this.stateOf(next).agentAuth ?? defaultAuth()) === 'subscription' ? USAGE_LIMIT_PAUSE : 'API credit exhausted'
        this.requeue(next, creditRequeueMode(this.stateOf(next).mode, Boolean(r.step)), why)
        this.save([next, ...this.order().filter((id) => id !== next)])
        if (why !== USAGE_LIMIT_PAUSE && this.o.config.auth.onCreditExhausted === 'fallback_subscription') {
          this.authOverride = 'subscription'
          this.o.log?.('API credit exhausted: the queue goes on with the subscription')
        } else if (!this.paused) {
          // Jobs running beside it go on; each that runs dry comes back to the queue the same way.
          this.pause(why)
          this.o.log?.(`${why}: the queue is paused until resumed from the pilot window`)
        }
      } else if (this.restartIfAsked(next)) {
        // Queued afresh, as the person asked while it ran.
      } else if (notesAfterEnd(this.o.root, next)) {
        // Notes the run took in after it had ended (sent while it exported): the window, which saw the job
        // running, queued no correction for them, so they would stay pending for good.
        this.requeue(next, 'correction', 'notes on the result')
      }
    } catch (e) {
      this.o.log?.(`${next}: could not run: ${e instanceof Error ? e.message : e}`)
      // A job that cannot even start must not block the queue.
      try {
        this.restartIfAsked(next)
        const s = this.stateOf(next)
        if (s.status === 'queued' || s.status === 'running' || s.status === 'paused') new Journal(journalOf(this.o.root, next)).append('job.failed', { error: e instanceof Error ? e.message : String(e), durationMs: 0 })
      } catch (e2) {
        // A disk error here must not become an unhandled rejection that ends serve.
        this.o.log?.(`${next}: could not journal the failure: ${e2 instanceof Error ? e2.message : e2}`)
      }
    }
  }
}

/** How a job whose API credit ran out goes back to the queue: from its model when the run left one, else from the scan. */
export const creditRequeueMode = (mode: string | null | undefined, exported: boolean): 'fresh' | 'correction' => (mode === 'correction' || exported ? 'correction' : 'fresh')
