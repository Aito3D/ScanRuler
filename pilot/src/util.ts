// SPDX-License-Identifier: AGPL-3.0-only
// What the pilot's parts share: formatting, the clock, requests to a job, stored settings, token use.

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { EventType, JournalEvent } from '../../shared/src/journal.ts'
import { t } from './locale.ts'
import { costOf, type AgentInfo, type ServerInfo } from './server.ts'
import { sendEvent } from './useJournal.ts'

export type Snap = JournalEvent<'snapshot.created'>

export const fmt = (v: number | undefined, digits = 3) => (v === undefined ? '—' : v.toFixed(digits))
/** An event's time of day, as the feed and the timeline show it. */
export const time = (ts: string) => new Date(ts).toLocaleTimeString('en-GB')
/** 75 000 ms → "1:15", 3 725 000 → "1:02:05". */
export const clock = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000))
  const [h, m, sec] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60]
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}
/** A key that is not a shortcut: with a modifier, typed in a field, or while a modal dialog is open (its keys are its own). */
export const typing = (e: KeyboardEvent) =>
  e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) || (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]') !== null)

/** The time now, once a second, while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}

/** A request to the job, through the pilot server's inbox. Returns an error to show, or null. */
export async function post(jobId: string | null, what: 'notes' | 'control' | 'queue', body: unknown): Promise<string | null> {
  try {
    const r = await fetch(what === 'queue' ? '/api/queue' : `/api/jobs/${encodeURIComponent(jobId!)}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return r.ok ? null : ((await r.json().catch(() => null))?.error ?? String(r.status))
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/** A request to the job, shown at once as the event the journal will get for it, and undone if the server refuses it. */
export function sendToJob<T extends EventType>(jobId: string, what: 'notes' | 'control', body: object, type: T, data: (rid: string) => JournalEvent<T>['data']): Promise<string | null> {
  const rid = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return sendEvent(jobId, rid, type, data(rid), () => post(jobId, what, { ...body, rid }))
}

export const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      // Private window or blocked storage: the setting lasts this visit only.
    }
  },
}

/** A view setting kept in this browser, so every job opens with the person's last choice. */
export function useSaved<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [v, setV] = useState<T>(() => {
    try {
      const saved = JSON.parse(store.get(key) ?? 'null')
      // A setting saved by an older build may lack a field, or have another shape: what is missing comes from the default.
      if (saved === null || typeof saved !== typeof initial) return initial
      return typeof initial === 'object' && !Array.isArray(initial) ? { ...initial, ...saved } : saved
    } catch {
      return initial
    }
  })
  useEffect(() => store.set(key, JSON.stringify(v)), [key, v])
  return [v, setV]
}

export type UsageEvent = JournalEvent<'usage.recorded'>

/** The run in hand: the events from the last start from the scan on. A correction pass carries its run on; a part
 *  run again from scratch starts its count anew (four runs of one part once read as one bill). */
export function lastRun(events: JournalEvent[]): JournalEvent[] {
  const from = events.map((e) => e.type === 'job.started' && e.data.mode === 'fresh').lastIndexOf(true)
  return from > 0 ? events.slice(from) : events
}

/** The run's token use, its cost as the claude CLI reckons it, else at the configured prices. */
/** Whether the job's analysis left regions of the scan to show (none in a job made before they were read). */
export const hasRegions = (events: JournalEvent[]) => events.some((e) => e.type === 'analysis.created' && Boolean((e as JournalEvent<'analysis.created'>).data.regions))

export function usageOf(events: JournalEvent[], pricing: ServerInfo['pricing']) {
  const all = events.filter((e): e is UsageEvent => e.type === 'usage.recorded')
  // Each agent session (the build, a correction pass) ends with its total; turn lines stand in for a session still running or cut short.
  const totals = all.filter((e) => e.data.total)
  const lastTotal = totals.at(-1)?.seq ?? -1
  const counted = [...totals, ...all.filter((e) => !e.data.total && e.seq > lastTotal)]
  const sum = (k: 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens') => counted.reduce((n, e) => n + (e.data.usage[k] ?? 0), 0)
  const read = sum('cache_read_input_tokens')
  const cached = read + sum('cache_creation_input_tokens')
  // Each line at what the CLI reported for it, else at its model's configured price; null when one has neither.
  const priced = counted.map((e) => e.data.costUsd ?? (e.data.model && pricing.models[e.data.model] ? costOf(e.data.usage, pricing.models[e.data.model]) : null))
  const cost = priced.length && priced.every((c) => c !== null) ? priced.reduce((a, c) => a! + c!, 0) : null
  const estimated = counted.some((e) => e.data.costUsd === undefined)
  return {
    turns: totals.reduce((n, e) => n + e.data.turn, 0) + all.filter((e) => !e.data.total && e.seq > lastTotal && e.data.turn > 0).length,
    input: sum('input_tokens') + cached,
    read,
    output: sum('output_tokens'),
    model: all.at(-1)?.data.model,
    // The CLI reports in USD; an estimate is in the configured currency (USD unless set otherwise).
    cost: cost === null ? null : { amount: cost, currency: estimated ? pricing.currency : 'USD' },
    estimated,
  }
}

export type Usage = ReturnType<typeof usageOf>

// The thresholds sit where rounding would carry into the next unit (999 500 is "1.0 M", not "1000 k"); a rate per minute is no whole number.
export const tokens = (n: number) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)} M` : n >= 999.5 ? `${(n / 1000).toFixed(n >= 99_950 ? 0 : 1)} k` : String(Math.round(n)))
export const money = (c: { amount: number; currency: string }) => c.amount.toLocaleString('en-US', { style: 'currency', currency: c.currency })

/** The label a model id goes by in the config, else the id itself. */
export function modelLabel(id: string | null | undefined, agent: AgentInfo): string {
  if (!id) return agent.defaultModel ? `${t.agent.defaultModel} (${modelLabel(agent.defaultModel, agent)})` : t.agent.defaultModel
  // The longest matching id wins, so 'claude-opus-4-5' is not taken for a listed 'claude-opus-4'.
  return agent.models.filter((m) => id.startsWith(m.id)).sort((a, b) => b.id.length - a.id.length)[0]?.label ?? id
}

/** The features a snapshot has that the one before had not, and those it lost, by name. */
export function featureChange(before: unknown, after: unknown): { added: string[]; removed: string[] } {
  const names = (f: unknown) => new Set(Array.isArray(f) ? f.map((x) => (x as { name?: unknown })?.name).filter((n): n is string => typeof n === 'string') : [])
  const [b, a] = [names(before), names(after)]
  return { added: [...a].filter((n) => !b.has(n)), removed: [...b].filter((n) => !a.has(n)) }
}

/** The index of the first snapshot at or after `seq` (snapshots are in seq order), else the last one. */
export function snapAtOrAfter(snaps: { seq: number }[], seq: number): number {
  let [lo, hi] = [0, snaps.length - 1]
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (snaps[mid].seq >= seq) hi = mid
    else lo = mid + 1
  }
  return Math.max(0, lo)
}
