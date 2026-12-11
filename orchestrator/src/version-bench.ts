// SPDX-License-Identifier: AGPL-3.0-only
// The benchmark run at every major version: the same three real scans, several times each, read off their journals
// down to the stage and the tool, kept in orchestrator/bench/<label>.json and set beside the version before
// (docs-pilot/specs/2026-12-11-version-bench-design.md).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { journalSpend } from './billing.ts'
import type { Config } from './config.ts'
import { readJournal, type JournalEvent } from './journal.ts'
import { runMetrics } from './metrics.ts'
import { fixtureSet, regress, resultReadings } from './regress.ts'
import { batchedTools, BATCH_TOOL, REPO } from './upstream-adapter/index.ts'

export const BENCH_SCANS = ['Mesh_Project_20261128213703', 'Support_camera', 'Mesh_Project_20260921111303']
export const BENCH_DIR = join(REPO, 'orchestrator', 'bench')
/** The jobs of every version, models and all: one folder, so one window shows them side by side. */
export const BENCH_ROOT = join(REPO, 'outbox', 'bench')

/** `grouped`: calls made inside a batch, which is timed as a whole under its own name. `chars`: of the answers as the
 *  journal keeps them (16,000 characters each at most). */
export interface ToolUse {
  calls: number
  grouped: number
  ms: number
  maxMs: number
  failed: number
  chars: number
}

export interface BenchRun {
  scan: string
  run: number
  /** Its job in outbox/bench/, to open in the window. */
  job: string
  status: string
  /** The machine's load over the run's last 15 minutes: other work on it slows a run. */
  load: number
  reason: string | null
  withinPct: number | null
  p99: number | null
  volumeErrorPct: number | null
  features: number | null
  durationMs: number
  roughModelMs: number | null
  readsBeforeRough: number | null
  costUsd: number | null
  tokens: number
  turns: number
  stages: Record<string, number>
  tools: Record<string, ToolUse>
}

export interface BenchVersion {
  label: string
  commit: string
  appVersion: string | null
  date: string
  settings: Record<string, unknown>
  /** A fingerprint of each scan with its profile and brief. */
  scans: Record<string, string>
  runs: BenchRun[]
}

/** A run from its whole journal, so a job carried on after a lost connection counts in full. */
export function benchRun(events: JournalEvent[], o: Pick<BenchRun, 'scan' | 'run' | 'job' | 'status' | 'load'>, pricing: Config['pricing']): BenchRun {
  const stages: Record<string, number> = {}
  const tools: Record<string, ToolUse> = {}
  const tool = (name: string) => (tools[name] ??= { calls: 0, grouped: 0, ms: 0, maxMs: 0, failed: 0, chars: 0 })
  let open: { stage: string; from: number } | null = null
  const close = (ts: string) => {
    if (open) stages[open.stage] = (stages[open.stage] ?? 0) + Date.parse(ts) - open.from
    open = null
  }
  for (const e of events) {
    if (e.type === 'stage.started') {
      close(e.ts)
      open = { stage: e.data.stage, from: Date.parse(e.ts) }
    } else if (e.type === 'stage.finished') close(e.ts)
    else if (e.type === 'tool.called') {
      tool(e.data.tool).calls++
      if (e.data.tool === BATCH_TOOL) for (const t of batchedTools((e.data.args ?? {}) as Record<string, unknown>)) tool(t).grouped++
    } else if (e.type === 'tool.result') {
      const t = tool(e.data.tool)
      t.ms += e.data.ms
      t.maxMs = Math.max(t.maxMs, e.data.ms)
      t.chars += e.data.text.length
      if (!e.data.ok) t.failed++
    }
  }
  close(events.at(-1)!.ts)
  const durationMs = Date.parse(events.at(-1)!.ts) - Date.parse(events[0].ts)
  const check = events.findLast((e): e is JournalEvent<'validation.result'> => e.type === 'validation.result')
  const m = runMetrics(events, 0, { jobId: '', scan: '', agent: '', profile: '', status: o.status, durationMs, appVersion: null, minWithinPct: check?.data.criteria.minWithinPct })
  const got = resultReadings(events)
  const spent = journalSpend(events, pricing)
  return {
    ...o,
    // Kept in git: no path of this machine.
    reason: m.reason?.replace(/\/(?:Users|home|private|var|tmp)\/\S+/g, '<path>') ?? null,
    withinPct: got.withinPct ?? null,
    p99: got.p99 ?? null,
    volumeErrorPct: got.volumeErrorPct ?? null,
    features: got.features ?? null,
    durationMs,
    roughModelMs: m.roughModelMs ?? null,
    readsBeforeRough: m.readsBeforeRough ?? null,
    costUsd: spent.costUsd ?? null,
    tokens: m.tokens.input + m.tokens.output + m.tokens.cacheRead + m.tokens.cacheCreation,
    turns: spent.turns ?? m.turns,
    stages,
    tools,
  }
}

interface Measure {
  name: string
  of: (r: BenchRun) => number | null
  unit?: string
  digits?: number
  moreIsBetter?: boolean
}

const MEASURES: Measure[] = [
  { name: 'within', of: (r) => r.withinPct, unit: ' %', digits: 1, moreIsBetter: true },
  { name: 'p99', of: (r) => r.p99, unit: ' mm', digits: 2 },
  { name: 'volume error', of: (r) => r.volumeErrorPct, unit: ' %', digits: 2 },
  { name: 'total time', of: (r) => r.durationMs / 60_000, unit: ' min', digits: 1 },
  { name: 'first close model', of: (r) => r.roughModelMs && r.roughModelMs / 60_000, unit: ' min', digits: 1 },
  { name: 'readings before it', of: (r) => r.readsBeforeRough },
  { name: 'cost', of: (r) => r.costUsd, unit: ' $', digits: 2 },
  { name: 'tokens', of: (r) => r.tokens / 1e6, unit: ' M', digits: 1 },
  { name: 'turns', of: (r) => r.turns },
  { name: 'machine load', of: (r) => r.load, digits: 1 },
]

const median = (v: number[]) => {
  const s = v.toSorted((a, b) => a - b)
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2
}
const known = (v: (number | null)[]) => v.filter((x): x is number => x !== null)
const ended = (v: BenchVersion) => v.runs.filter((r) => r.status !== 'failed')

/** Better or worse only when no run of one version falls among the other's: a single run moves a lot by chance. */
function verdict(a: number[], b: number[], moreIsBetter = false): string {
  if (a.length < 2 || b.length < 2) return ''
  const [below, above] = [Math.max(...b) < Math.min(...a), Math.min(...b) > Math.max(...a)]
  if (below || above) return above === moreIsBetter ? 'better' : 'worse'
  return 'within the spread'
}

/** The middle value, its change and what it is worth; alone, the middle and its range. */
function cells(a: number[] | null, b: number[], m: { unit?: string; digits?: number; moreIsBetter?: boolean }): string[] {
  const f = (v: number[]) => (v.length ? median(v).toFixed(m.digits ?? 0) : '-')
  const unit = b.length ? (m.unit ?? '') : ''
  if (!a) return [`${f(b)}${unit}`, b.length > 1 ? `${Math.min(...b).toFixed(m.digits ?? 0)} to ${Math.max(...b).toFixed(m.digits ?? 0)}` : '']
  if (f(a) === f(b)) return [`${f(a)} → ${f(b)}${unit}`, '', '']
  const change = a.length && b.length && median(a) ? Math.round((median(b) / median(a) - 1) * 100) : 0
  return [`${f(a)} → ${f(b)}${unit}`, change ? `(${change > 0 ? '+' : ''}${change} %)` : '', verdict(a, b, m.moreIsBetter)]
}

/** One value per round of every scan, rounds with a run failed or missing left out. */
function perRound(v: BenchVersion, of: (runs: BenchRun[]) => number): number[] {
  const scans = new Set(v.runs.map((r) => r.scan))
  return [...new Set(v.runs.map((r) => r.run))]
    .map((n) => ended(v).filter((r) => r.run === n))
    .filter((runs) => runs.length === scans.size)
    .map(of)
}

const table = (rows: string[][]) => {
  const widths = rows.reduce<number[]>((w, r) => r.map((c, i) => Math.max(w[i] ?? 0, c.length)), [])
  return rows.map((r) => `  ${r.map((c, i) => c.padEnd(widths[i])).join('  ')}`.trimEnd())
}

/** What differs between two settings, by its path. */
function changed(a: unknown, b: unknown, path = ''): string[] {
  const plain = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
  if (plain(a) && plain(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => changed(a[k], b[k], path ? `${path}.${k}` : k))
  const [ja, jb] = [JSON.stringify(a), JSON.stringify(b)]
  return ja === jb ? [] : [`${path}: ${ja} → ${jb}`]
}

/** A version, beside an earlier one when given. */
export function benchReport(v: BenchVersion, before?: BenchVersion): string {
  const title = (x: BenchVersion) => `${x.label} (${x.commit}, ${x.date.slice(0, 10)})`
  const out = [before ? `${title(before)} → ${title(v)}` : title(v)]
  if (before) {
    const diff = changed(before.settings, v.settings)
    for (const s of Object.keys(v.scans)) if (before.scans[s] !== v.scans[s]) diff.push(`${s}: its scan or brief`)
    if (diff.length) out.push('', 'Not the same in both, so part of a difference may come from it:', ...diff.map((d) => `  ${d}`))
  }
  for (const scan of Object.keys(v.scans)) {
    out.push('', scan)
    for (const x of before ? [before, v] : [v]) {
      const runs = x.runs.filter((r) => r.scan === scan)
      const failed = runs.filter((r) => r.status === 'failed')
      if (failed.length) out.push(`  ${x.label}: ${failed.length} of ${runs.length} runs failed: ${failed.map((r) => r.reason ?? '?').join('; ')}`)
    }
    const values = (x: BenchVersion, m: Measure) => known(ended(x).filter((r) => r.scan === scan).map(m.of))
    out.push(...table(MEASURES.map((m) => [m.name, ...cells(before ? values(before, m) : null, values(v, m), m)])))
  }
  const all = before ? [...v.runs, ...before.runs] : v.runs
  const sum = (x: BenchVersion, of: (r: BenchRun) => number) => perRound(x, (runs) => runs.reduce((t, r) => t + of(r), 0))
  const pair = (read: (x: BenchVersion) => number[], m: { unit?: string }) => cells(before ? read(before) : null, read(v), m)
  const stages = [...new Set(all.flatMap((r) => Object.keys(r.stages)))]
  out.push('', 'Stages, all scans together', ...table(stages.map((s) => [s, ...pair((x) => sum(x, (r) => (r.stages[s] ?? 0) / 1000), { unit: ' s' })])))
  const time = (t: string) => Math.max(...[v, ...(before ? [before] : [])].map((x) => median([0, ...sum(x, (r) => r.tools[t]?.ms ?? 0)])))
  const tools = [...new Set(all.flatMap((r) => Object.keys(r.tools)))].sort((a, b) => time(b) - time(a))
  out.push(
    '',
    'Tools, all scans together (calls count those inside a group, whose time is under the group)',
    ...table([
      ['tool', 'calls', 'time', ...(before ? ['', ''] : ['range']), 'slowest', 'failed'],
      ...tools.map((t) => [
        t,
        pair((x) => sum(x, (r) => (r.tools[t]?.calls ?? 0) + (r.tools[t]?.grouped ?? 0)), {})[0],
        ...pair((x) => sum(x, (r) => (r.tools[t]?.ms ?? 0) / 1000), { unit: ' s' }),
        pair((x) => perRound(x, (runs) => Math.max(...runs.map((r) => (r.tools[t]?.maxMs ?? 0) / 1000))), { unit: ' s' })[0],
        pair((x) => sum(x, (r) => r.tools[t]?.failed ?? 0), {})[0],
      ]),
    ]),
  )
  return out.join('\n')
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim()
const commitNow = () => `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '-uno') ? '+changes' : ''}`

function fingerprintOf(scan: string): string {
  const f = fixtureSet().find((x) => x.name === scan)
  if (!f) throw new Error(`bench: no scan ${scan} in fixtures/`)
  const { profile, brief, excuses } = f.expect
  return createHash('sha256').update(readFileSync(f.path)).update(JSON.stringify({ profile, brief, excuses })).digest('hex').slice(0, 16)
}

const readVersion = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as BenchVersion

/** The version benched last before this one. */
export function versionBefore(v: BenchVersion, dir = BENCH_DIR): BenchVersion | undefined {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readVersion(join(dir, f)))
    .filter((x) => x.label !== v.label && x.date < v.date)
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1)
}

/** Every scan `runs` times, one job at a time, saved after each: called again, it goes on where it stopped. */
export async function versionBench(o: { label: string; runs: number; agent: 'mock' | 'claude'; config: Config; dir?: string; root?: string; log?: (s: string) => void; commit?: string; fingerprint?: (scan: string) => string; regress?: typeof regress }): Promise<BenchVersion> {
  if (!/^\w[\w.-]*$/.test(o.label)) throw new Error('bench: --label is a name such as v1 (letters, digits, dots and dashes)')
  if (!Number.isInteger(o.runs) || o.runs < 1) throw new Error('bench: --runs is a whole number, 1 or more')
  const dir = o.dir ?? BENCH_DIR
  const root = o.root ?? BENCH_ROOT
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${o.label}.json`)
  const { models: _, ...agent } = o.config.agent
  const now: BenchVersion = {
    label: o.label,
    commit: o.commit ?? commitNow(),
    appVersion: null,
    date: new Date().toISOString(),
    settings: JSON.parse(JSON.stringify({ with: o.agent, auth: o.config.auth.mode, agent, budgets: o.config.budgets, profiles: o.config.profiles })),
    scans: Object.fromEntries(BENCH_SCANS.map((s) => [s, (o.fingerprint ?? fingerprintOf)(s)])),
    runs: [],
  }
  const v = existsSync(path) ? readVersion(path) : now
  const moved = changed({ commit: v.commit, scans: v.scans, ...v.settings }, { commit: now.commit, scans: now.scans, ...now.settings })
  if (moved.length) throw new Error(`bench: ${o.label} was started on something else (${moved.join(', ')}): give another --label`)
  for (let run = 1; run <= o.runs; run++)
    for (const scan of BENCH_SCANS) {
      if (v.runs.some((r) => r.scan === scan && r.run === run)) continue
      o.log?.(`${o.label}: ${scan}, run ${run} of ${o.runs}`)
      // Read again by every run, or the later ones would look faster.
      rmSync(join(root, 'jobs', '.cache'), { recursive: true, force: true })
      const [r] = await (o.regress ?? regress)({ agent: o.agent, only: scan, config: o.config, root, tag: `${o.label}-run${run}`, log: o.log })
      const job = r.jobId!
      const done = benchRun(readJournal(join(root, 'jobs', job, 'journal.jsonl')), { scan, run, job, status: r.metrics?.status ?? 'failed', load: +loadavg()[2].toFixed(1) }, o.config.pricing)
      // Its figures say when the quota ran out, not how good the version is.
      if (/credit exhausted/i.test(done.reason ?? '')) {
        for (const d of ['jobs', 'outbox']) rmSync(join(root, d, job), { recursive: true, force: true })
        throw new Error(`bench: the usage limit was reached. ${v.runs.length} runs are saved: the same command goes on from there once it is back`)
      }
      v.appVersion = r.metrics?.upstream.appVersion ?? v.appVersion
      v.runs.push(done)
      writeFileSync(path, `${JSON.stringify(v, null, 1)}\n`)
    }
  return v
}
