// SPDX-License-Identifier: AGPL-3.0-only
// One line per run in jobs/metrics.jsonl: did it succeed, what did it cost
// (turns, tokens, money, minutes), whether the person accepted it, on which
// upstream. Made from the run's own journal events.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { measuringCalls } from './upstream-adapter/index.ts'

export interface UpstreamPin {
  commit: string
  appVersion: string
  mcpVersion: string
}

export const PIN_PATH = fileURLToPath(new URL('../upstream.lock.json', import.meta.url))
export const readPin = (): UpstreamPin | null => (existsSync(PIN_PATH) ? (JSON.parse(readFileSync(PIN_PATH, 'utf8')) as UpstreamPin) : null)

export interface RunMetrics {
  ts: string
  jobId: string
  scan: string
  attempt: number
  mode: string
  agent: string
  model: string | null
  profile: string
  status: string
  reason: string | null
  criteriaMet: boolean | null
  /** Approved by the person during the run (done whatever criteriaMet says). */
  accepted: boolean
  failed: string[]
  withinPct: number | null
  turns: number
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }
  costUsd: number | null
  durationMs: number
  agentSessions: number
  /** From the start of a fresh run to the first check close to the limit (ROUGH_BELOW_LIMIT_PCT), and the readings
   *  of the scan the agent took before it; null when none got there, absent in older lines. */
  roughModelMs?: number | null
  readsBeforeRough?: number | null
  upstream: { appVersion: string | null; pinned: string | null }
}

const of = <T extends JournalEvent['type']>(events: JournalEvent[], type: T) => events.filter((e) => e.type === type) as JournalEvent<T>[]

/** Points under the profile's share within from which a model counts as roughly there: a first solid says little (one
 *  stood at 28.9 % within at 5 min, the next at 73.9 % at 17). */
export const ROUGH_BELOW_LIMIT_PCT = 10

// Read off the checks, not the snapshots: a snapshot's share is upstream's quick compare, on another scale than the limit
// (55 % where the check read 84.5 %).
function roughModel(run: JournalEvent[], minWithinPct?: number): { roughModelMs: number | null; readsBeforeRough: number | null } {
  const start = of(run, 'job.started').at(-1)
  const rough = of(run, 'validation.result').find((e) => (e.data.metrics.withinPct ?? -1) >= (minWithinPct ?? Infinity) - ROUGH_BELOW_LIMIT_PCT)
  if (start?.data.mode !== 'fresh' || !rough) return { roughModelMs: null, readsBeforeRough: null }
  const ms = Date.parse(rough.ts) - Date.parse(start.ts)
  const reads = of(run, 'tool.called').filter((e) => e.seq < rough.seq && e.data.by === 'agent')
  return { roughModelMs: Number.isFinite(ms) ? ms : null, readsBeforeRough: reads.reduce((n, e) => n + measuringCalls(e.data.tool, (e.data.args ?? {}) as Record<string, unknown>), 0) }
}

/** A run's metrics from the events it wrote (those after `fromSeq`). */
export function runMetrics(events: JournalEvent[], fromSeq: number, o: { jobId: string; scan: string; agent: string; profile: string; status: string; durationMs: number; appVersion: string | null; minWithinPct?: number }): RunMetrics {
  const run = events.filter((e) => e.seq > fromSeq)
  const turns = of(run, 'usage.recorded').filter((e) => !e.data.total)
  const sum = (k: 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens') => turns.reduce((t, e) => t + (e.data.usage[k] ?? 0), 0)
  const costs = of(run, 'usage.recorded').filter((e) => e.data.total && typeof e.data.costUsd === 'number')
  const finalCheck = of(run, 'validation.result').filter((e) => e.data.phase === 'final').at(-1)
  const end = of(run, 'job.finished').at(-1)
  const started = of(run, 'job.started').at(-1)
  return {
    ts: new Date().toISOString(),
    jobId: o.jobId,
    scan: o.scan,
    attempt: started?.data.attempt ?? 0,
    mode: started?.data.mode ?? (of(run, 'job.recovered').length ? 'recover' : 'fresh'),
    agent: o.agent,
    // The agent's, not the planning call's (turn 0).
    model: (turns.find((e) => e.data.turn > 0 && e.data.model) ?? turns.find((e) => e.data.model))?.data.model ?? null,
    profile: o.profile,
    status: o.status,
    reason: end?.data.reason ?? of(run, 'job.failed').at(-1)?.data.error ?? null,
    criteriaMet: finalCheck?.data.met ?? null,
    accepted: of(run, 'job.approved').length > 0,
    failed: finalCheck?.data.failed.map((f) => f.criterion) ?? [],
    withinPct: finalCheck?.data.metrics.withinPct ?? null,
    turns: turns.filter((e) => e.data.turn > 0).length,
    tokens: { input: sum('input_tokens'), output: sum('output_tokens'), cacheRead: sum('cache_read_input_tokens'), cacheCreation: sum('cache_creation_input_tokens') },
    costUsd: costs.length ? costs.reduce((t, e) => t + (e.data.costUsd ?? 0), 0) : null,
    durationMs: o.durationMs,
    agentSessions: of(run, 'agent.ended').length,
    ...roughModel(run, o.minWithinPct),
    upstream: { appVersion: o.appVersion, pinned: readPin()?.appVersion ?? null },
  }
}

export function appendMetrics(root: string, m: RunMetrics): void {
  mkdirSync(join(root, 'jobs'), { recursive: true })
  appendFileSync(join(root, 'jobs', 'metrics.jsonl'), `${JSON.stringify(m)}\n`)
}

export function readMetrics(root: string): RunMetrics[] {
  const path = join(root, 'jobs', 'metrics.jsonl')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as RunMetrics]
      } catch {
        return []
      }
    })
}
