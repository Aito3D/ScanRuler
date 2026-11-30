// SPDX-License-Identifier: AGPL-3.0-only
// The selected job's journal, live: the server sends it whole on connect, then
// each new event. A reconnect asks only for the events after the last one held.
import { useEffect, useMemo, useState } from 'react'
import type { EventType, JournalEvent } from '../../shared/src/journal.ts'
import { onLive } from './live.ts'

// Events shown before the job's journal has them (optimistic updates): each goes
// once the journal holds an event with its rid, or when its request fails (the rollback).
type Sent = { jobId: string; rid: string; event: JournalEvent }
const sent = new Map<string, Sent>()
const sentReaders = new Set<() => void>()
const sentChanged = () => sentReaders.forEach((f) => f())
let localSeq = 0
const ridOf = (e: JournalEvent) => {
  const d = e.data as { rid?: string; noteId?: string }
  return d.rid ?? d.noteId
}
// The run may take no notice of these (a pause once it has stopped) while the server still answers 202:
// they go after a while, or as soon as a later event says where the job stands, so a ghost never outlives the truth.
const UNSURE = new Set<EventType>(['job.paused', 'job.resumed', 'job.stop_requested'])
const SETTLED_BY = new Set<EventType>(['job.paused', 'job.resumed', 'job.stop_requested', 'job.finished', 'job.failed'])
export const UNSURE_MS = 5000

/** The job's events, its unconfirmed ones on top; forgets those the journal now holds or has overtaken. */
export function withSent(server: JournalEvent[], jobId: string | null): JournalEvent[] {
  const mine = [...sent.values()].filter((s) => s.jobId === jobId)
  if (!mine.length) return server
  const have = new Set(server.map(ridOf))
  const settled = server.filter((e) => SETTLED_BY.has(e.type)).at(-1)?.ts
  const gone = (s: Sent) => have.has(s.rid) || (UNSURE.has(s.event.type) && settled !== undefined && settled >= s.event.ts)
  for (const s of mine) if (gone(s)) sent.delete(s.rid)
  const left = mine.filter((s) => sent.has(s.rid))
  return left.length ? [...server, ...left.map((s) => s.event)] : server
}

/** Shows `type`/`data` on the job at once, then sends `request` with the same rid; undone if it fails. Returns its error, or null. */
export async function sendEvent<T extends EventType>(jobId: string, rid: string, type: T, data: JournalEvent<T>['data'], request: () => Promise<string | null>): Promise<string | null> {
  sent.set(rid, { jobId, rid, event: { seq: --localSeq, ts: new Date().toISOString(), type, data } as JournalEvent })
  sentChanged()
  const err = await request()
  if (err && sent.delete(rid)) sentChanged()
  else if (!err && UNSURE.has(type)) setTimeout(() => sent.delete(rid) && sentChanged(), UNSURE_MS)
  return err
}

const NONE: JournalEvent[] = []

export function useJournal(jobId: string | null): { events: JournalEvent[]; connected: boolean } {
  // Kept with the job they belong to: on a switch, the first render must not pair the new job with the old one's events.
  const [held, setHeld] = useState<{ jobId: string | null; events: JournalEvent[]; connected: boolean }>({ jobId, events: [], connected: false })
  const mine = held.jobId === jobId
  const server = mine ? held.events : NONE
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    sentReaders.add(bump)
    return () => void sentReaders.delete(bump)
  }, [])
  const events = useMemo(() => withSent(server, jobId), [server, jobId, tick])
  useEffect(() => {
    setHeld({ jobId, events: [], connected: false })
    if (!jobId) return
    let ws: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    let after = -1
    const open = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?job=${encodeURIComponent(jobId)}${after >= 0 ? `&after=${after}` : ''}`)
      ws.onopen = () => {
        if (stopped) return
        setHeld((h) => (h.jobId === jobId ? { ...h, connected: true } : h))
      }
      ws.onmessage = (m) => {
        // A message still in flight from the previous job's socket must not land in this job's list.
        if (stopped) return
        let msg: { type?: string; events?: JournalEvent[] }
        try {
          msg = JSON.parse(String(m.data))
        } catch {
          return
        }
        if (msg.type !== 'events' || !Array.isArray(msg.events) || !msg.events.length) return
        // The server sends events in seq order; spreading a whole journal into Math.max would overflow the stack.
        after = Math.max(after, msg.events[msg.events.length - 1].seq)
        setHeld((h) => (h.jobId === jobId ? { ...h, events: [...h.events, ...msg.events!] } : h))
      }
      ws.onclose = () => {
        if (stopped) return
        setHeld((h) => (h.jobId === jobId ? { ...h, connected: false } : h))
        retry = setTimeout(open, 1500)
      }
    }
    open()
    return () => {
      stopped = true
      clearTimeout(retry)
      ws?.close()
    }
  }, [jobId])
  return { events, connected: mine && held.connected }
}

export interface JobSummary {
  jobId: string
  scan: string | null
  status: string
  stage: string | null
  snapshots: number
  created: string | null
  position: number | null
  /** Queued, but on hold: skipped until released. */
  held: boolean
  mode: string
  attempts: number
  endReason: string | null
  withinPct: number | null
  tolerance: number | null
  turns: number
  tokens: number
  criteriaMet: boolean | null
  profile: string | null
  runStarted: string | null
  runEnded: string | null
  model: string | null
  auth: 'subscription' | 'api_key' | null
  costUsd: number | null
  /** What the person asked of a live run that it is still carrying out (absent from older servers): a stop, an acceptance, or a resume waiting for a slot. */
  control?: 'stopping' | 'accepted' | 'waiting' | null
}

// Changes to the job list shown before the server has them; each is taken away when
// its request fails (the rollback) or once the list has been read again after it.
type JobsChange = (jobs: JobSummary[]) => JobSummary[]
const jobChanges = new Set<JobsChange>()
const jobReaders = new Set<() => void>()
const jobsChanged = () => jobReaders.forEach((f) => f())
let reloadJobs: () => Promise<void> = async () => {}

/** Shows `change` on the job list; the returned function takes it away. */
export function showJobs(change: JobsChange): () => void {
  jobChanges.add(change)
  jobsChanged()
  return () => jobChanges.delete(change) && jobsChanged()
}
/** Reads the job list again now. */
export const refreshJobs = () => reloadJobs()

/** Shows `change` at once, then sends `request`: undone if it fails, kept until the server's list has it if not. Returns its error, or null. */
export async function changeJobs(change: JobsChange, request: () => Promise<string | null>): Promise<string | null> {
  const hide = showJobs(change)
  const err = await request()
  if (!err) await reloadJobs()
  hide()
  return err
}

/** The jobs on disk, as the server sends them when they change, with the changes not yet confirmed on top. */
export function useJobs(): JobSummary[] | null {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let stopped = false
    // A poll that left before a change was confirmed must not land after the reload that followed it.
    let asked = 0
    let shown = 0
    const load = () => {
      const n = ++asked
      return fetch('/api/jobs')
        .then((r) => (r.ok ? r.json() : null))
        .then((j: JobSummary[] | null) => {
          // An error answer is not a list: the last good one stays.
          if (stopped || n < shown || !Array.isArray(j)) return
          shown = n
          setJobs(j)
        })
        .catch(() => {})
    }
    const bump = () => setTick((k) => k + 1)
    reloadJobs = load
    jobReaders.add(bump)
    load()
    // A list the server sent supersedes any read still on its way.
    const off = onLive<JobSummary[]>('jobs', (j) => {
      if (stopped || !Array.isArray(j)) return
      shown = ++asked
      setJobs(j)
    })
    return () => {
      stopped = true
      off()
      jobReaders.delete(bump)
    }
  }, [])
  return useMemo(() => jobs && [...jobChanges].reduce((js, f) => f(js), jobs), [jobs, tick])
}

export type QueueAction = { action: 'move'; jobId: string; to: number } | { action: 'cancel' | 'requeue' | 'delete' | 'hold' | 'release'; jobId: string }

/** What a queue action will do to the job list, shown before the server has done it. */
export function queueChange(a: QueueAction): JobsChange {
  return (jobs) => {
    const order = jobs.filter((j) => j.position !== null).sort((x, y) => x.position! - y.position!).map((j) => j.jobId)
    const drop = () => order.includes(a.jobId) && order.splice(order.indexOf(a.jobId), 1)
    const set = (o: Partial<JobSummary>) => jobs.map((j) => (j.jobId === a.jobId ? { ...j, ...o } : j))
    let list = jobs
    if (a.action === 'delete') list = jobs.filter((j) => j.jobId !== a.jobId)
    else if (a.action === 'hold' || a.action === 'release') list = set({ held: a.action === 'hold' })
    else if (a.action === 'requeue') {
      order.push(a.jobId)
      list = set({ status: 'queued', endReason: null })
    } else if (a.action === 'cancel' && order.includes(a.jobId)) {
      // A running job's cancel is a stop request: its run shows that when the agent stops.
      drop()
      list = set({ status: 'failed', endReason: 'cancelled by the person' })
    } else if (a.action === 'move') {
      drop()
      order.splice(a.to, 0, a.jobId)
    }
    return list.map((j) => {
      const p = order.indexOf(j.jobId)
      return p === (j.position ?? -1) ? j : { ...j, position: p < 0 ? null : p }
    })
  }
}
