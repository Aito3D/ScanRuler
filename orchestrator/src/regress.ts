// SPDX-License-Identifier: AGPL-3.0-only
// The end-to-end regression set: every fixture through the whole pipeline, its
// outcome checked against what is expected of it, its metrics tabled. With the
// mock agent it costs nothing and checks the plumbing (analysis, validation,
// export, report); with Claude it checks the modelling. Runs in a temporary
// root so the regression jobs stay out of jobs/; the summary goes to
// outbox/regress/<time>.json.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { keptSnapshots } from '../../shared/src/jobState.ts'
import { costOf, loadConfig, type Config, type Pricing } from './config.ts'
import { writeSyntheticFixtures } from './fixtures.ts'
import { readJournal } from './journal.ts'
import { readMetrics, type RunMetrics } from './metrics.ts'
import { SCAN_EXTENSIONS } from './queue.ts'
import { runJob, type CarriedExcuse } from './run.ts'
import { REPO } from './upstream-adapter/index.ts'

export interface Expectation {
  /** The status expected with the real agent. */
  status?: 'done' | 'needs_review'
  /** The status expected with the mock agent, which models a box (and a hole with mockEnv). */
  mockStatus?: 'done' | 'needs_review'
  mockEnv?: Record<string, string>
  planes?: number
  cylinders?: number
  holes?: number
  minWithinPct?: number
  profile?: string
  /** Given to the run as the person's brief: for a real job, its brief and the notes the person had to leave on it. */
  brief?: string
  /** Where the person's applied region notes were on the scan: the run excuses those places as the job did. */
  excuses?: CarriedExcuse[]
  /** What the real job ended with, approved by the person: a run with Claude that falls short of it by more than
   *  REFERENCE_MARGIN is a regression. */
  reference?: Reference
}

export interface Reference {
  withinPct?: number
  p99?: number
  volumeErrorPct?: number
  /** Features in the model's list. */
  features?: number
  costUsd?: number
  turns?: number
}

/** How far a run may fall short of its reference before it counts as a regression: points of share within
 *  tolerance and of volume error, mm of p99, and the share of the feature count it may differ by either way. */
export const REFERENCE_MARGIN = { withinPct: 2, p99: 0.1, volumeErrorPct: 1, features: 0.3 }

/** The run's result set against the job's: one check per reading both have. */
export function referenceChecks(got: { withinPct?: number; p99?: number; volumeErrorPct?: number; features?: number }, ref: Reference): RegressResult['checks'] {
  const checks: RegressResult['checks'] = []
  const m = REFERENCE_MARGIN
  const both = (a: number | undefined, b: number | undefined): a is number => a !== undefined && b !== undefined
  if (both(ref.withinPct, got.withinPct)) checks.push({ what: 'within vs the job', ok: got.withinPct! >= ref.withinPct - m.withinPct, got: got.withinPct, want: `≥ ${ref.withinPct - m.withinPct}` })
  if (both(ref.p99, got.p99)) checks.push({ what: 'p99 vs the job', ok: got.p99! <= ref.p99 + m.p99, got: got.p99, want: `≤ ${+(ref.p99 + m.p99).toFixed(3)}` })
  if (both(ref.volumeErrorPct, got.volumeErrorPct)) checks.push({ what: 'volume error vs the job', ok: got.volumeErrorPct! <= ref.volumeErrorPct + m.volumeErrorPct, got: got.volumeErrorPct, want: `≤ ${+(ref.volumeErrorPct + m.volumeErrorPct).toFixed(2)}` })
  if (both(ref.features, got.features)) {
    const slack = Math.max(2, Math.round(m.features * ref.features))
    checks.push({ what: 'features vs the job', ok: Math.abs(got.features! - ref.features) <= slack, got: got.features, want: `${ref.features} ± ${slack}` })
  }
  return checks
}

/** The result's readings from a journal: the last final validation, and the model's feature count off the snapshot
 *  that is the result (the one the person chose, else the last). A chosen snapshot has no final validation of its
 *  own: the validation made last before it stands in (its own, for a checkpoint). */
export function resultReadings(events: JournalEvent[]): { withinPct?: number; p99?: number; volumeErrorPct?: number; features?: number } {
  const lastEnd = events.findLastIndex((e) => e.type === 'job.finished')
  const chosen = events.findLastIndex((e) => e.type === 'job.result_chosen')
  const snaps = keptSnapshots(events)
  const n = chosen > lastEnd ? (events[chosen] as JournalEvent<'job.result_chosen'>).data.n : null
  const snap = n === null ? snaps.at(-1) : snaps.find((e) => e.data.n === n)
  const validations = events.filter((e): e is JournalEvent<'validation.result'> => e.type === 'validation.result' && (n === null ? e.data.phase === 'final' : e.seq < (snap?.seq ?? 0)))
  const m = validations.at(-1)?.data.metrics
  const features = Array.isArray(snap?.data.features) ? snap.data.features.length : undefined
  return { withinPct: m?.withinPct, p99: m?.p99, volumeErrorPct: m?.volumeErrorPct, features }
}

/** The synthetic parts, whose geometry is known. */
export const SYNTHETIC: Record<string, Expectation> = {
  'block-40x20x12': { status: 'done', mockStatus: 'done', planes: 6, cylinders: 0, minWithinPct: 95 },
  'stepped-shaft': { status: 'done', mockStatus: 'needs_review', planes: 3, cylinders: 2, holes: 0 },
  'plate-hole': { status: 'done', mockStatus: 'done', mockEnv: { EITRI_MOCK_HOLE: '10' }, planes: 6, cylinders: 1, holes: 1, minWithinPct: 95 },
}

export interface RegressResult {
  fixture: string
  ok: boolean
  checks: { what: string; ok: boolean; got: unknown; want: unknown }[]
  metrics: RunMetrics | null
  reference?: Expectation['reference']
}

/** The fixtures to run: the synthetic ones, then the scans in fixtures/ with fixtures/expectations.json. */
export function fixtureSet(dir = join(REPO, 'fixtures')): { name: string; path: string; expect: Expectation }[] {
  const synthetic = writeSyntheticFixtures(join(dir, 'synthetic')).map((path) => {
    const name = basename(path, extname(path))
    return { name, path, expect: SYNTHETIC[name] ?? {} }
  })
  const expectations: Record<string, Expectation> = existsSync(join(dir, 'expectations.json')) ? JSON.parse(readFileSync(join(dir, 'expectations.json'), 'utf8')) : {}
  const own = readdirSync(dir)
    .filter((f) => SCAN_EXTENSIONS.includes(extname(f).toLowerCase()))
    .map((f) => ({ name: basename(f, extname(f)), path: join(dir, f), expect: expectations[basename(f, extname(f))] ?? expectations[f] ?? { status: 'done' as const } }))
  return [...synthetic, ...own]
}

export async function regress(o: { agent: 'mock' | 'claude'; only?: string; model?: string; config?: Config; root?: string; log?: (s: string) => void }): Promise<RegressResult[]> {
  const config = o.config ?? loadConfig()
  const results: RegressResult[] = []
  for (const f of fixtureSet().filter((x) => !o.only || x.name.includes(o.only))) {
    // A root given is kept, its jobs open in the pilot; else each fixture's own, removed after.
    const root = o.root ?? mkdtempSync(join(tmpdir(), 'eitri-regress-'))
    o.log?.(`${f.name}: running (${o.agent})`)
    try {
      const r = await runJob(f.path, { agent: o.agent, auth: config.auth.mode, root, config, profile: f.expect.profile, brief: f.expect.brief, excuses: f.expect.excuses, model: o.model, agentEnv: o.agent === 'mock' ? f.expect.mockEnv : undefined })
      const events = readJournal(join(r.jobDir, 'journal.jsonl'))
      const graph = (events.find((e) => e.type === 'analysis.created') as JournalEvent<'analysis.created'> | undefined)?.data.graph
      const metrics = readMetrics(root).at(-1) ?? null
      const checks: RegressResult['checks'] = []
      const check = (what: string, got: unknown, want: unknown, ok = got === want) => checks.push({ what, ok, got, want })
      const wantStatus = o.agent === 'mock' ? f.expect.mockStatus : f.expect.status
      check('not failed', r.status, '≠ failed', r.status !== 'failed')
      if (wantStatus) check('status', r.status, wantStatus)
      if (f.expect.planes !== undefined) check('planes in the graph', graph?.planes.length, f.expect.planes)
      if (f.expect.cylinders !== undefined) check('cylinders in the graph', graph?.cylinders.length, f.expect.cylinders)
      if (f.expect.holes !== undefined) check('holes in the graph', graph?.cylinders.filter((c) => c.kind === 'hole').length, f.expect.holes)
      if (f.expect.minWithinPct !== undefined && wantStatus === 'done') check('share within tolerance', metrics?.withinPct, `≥ ${f.expect.minWithinPct}`, (metrics?.withinPct ?? 0) >= f.expect.minWithinPct)
      if (r.status !== 'failed') check('report written', existsSync(join(r.outDir, 'report.md')), true)
      // Modelling quality: the mock models a box, set against a real part's result it says nothing.
      if (o.agent === 'claude' && f.expect.reference) checks.push(...referenceChecks(resultReadings(events), f.expect.reference))
      const ok = checks.every((c) => c.ok)
      o.log?.(`${f.name}: ${ok ? 'ok' : 'FAILED'} (${r.status})`)
      results.push({ fixture: f.name, ok, checks, metrics, ...(f.expect.reference ? { reference: f.expect.reference } : {}) })
    } finally {
      // Each run's scan copy, snapshots and projects: tens of MB a fixture, read above.
      if (!o.root) rmSync(root, { recursive: true, force: true })
    }
  }
  return results
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(n))

export function regressTable(results: RegressResult[]): string {
  const rows = results.map((r) => {
    const m = r.metrics
    const tokens = m ? m.tokens.input + m.tokens.output + m.tokens.cacheRead + m.tokens.cacheCreation : 0
    return [
      r.ok ? 'ok' : 'FAIL',
      r.fixture,
      m?.status ?? '?',
      m?.criteriaMet === null || m?.criteriaMet === undefined ? '-' : m.criteriaMet ? 'met' : `not met (${m.failed.join(', ')})`,
      `${m?.withinPct === null || m?.withinPct === undefined ? '-' : `${m.withinPct.toFixed(1)} %`}${r.reference?.withinPct !== undefined ? ` (job ${r.reference.withinPct.toFixed(1)} %)` : ''}`,
      String(m?.turns ?? 0),
      k(tokens),
      m?.costUsd === null || m?.costUsd === undefined ? '-' : `$${m.costUsd.toFixed(2)}`,
      m ? `${(m.durationMs / 1000).toFixed(0)} s` : '-',
      String(m?.agentSessions ?? 0),
    ]
  })
  const head = ['', 'fixture', 'status', 'criteria', 'within', 'turns', 'tokens', 'cost', 'time', 'sessions']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join('  ')
  const failures = results.flatMap((r) => r.checks.filter((c) => !c.ok).map((c) => `  ${r.fixture}: ${c.what}: got ${JSON.stringify(c.got)}, want ${JSON.stringify(c.want)}`))
  return [line(head), ...rows.map(line), ...(failures.length ? ['', 'What broke:', ...failures] : [])].join('\n')
}

export function saveRegress(results: RegressResult[], agent: string, model?: string): string {
  const dir = join(REPO, 'outbox', 'regress')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${agent}${model ? `-${model.replace(/[^\w.-]/g, '_')}` : ''}.json`)
  writeFileSync(path, JSON.stringify({ agent, model: model ?? null, results }, null, 2))
  return path
}

/** What the whole job cost, every run of it, from its journal: metrics.jsonl misses a run that ended without its
 *  record (killed, recovered), which left one bench reference at $1.66 and 15 turns for $6.02 and 88. Each session at
 *  the CLI's total, else its streamed turns at the configured price. */
export function journalSpend(events: JournalEvent[], pricing: Pricing): { costUsd?: number; turns?: number } {
  let cost = 0
  let turns = 0
  let open: JournalEvent<'usage.recorded'>[] = []
  const priced = (e: JournalEvent<'usage.recorded'>) => (e.data.model && pricing.models[e.data.model] ? costOf(e.data.usage, pricing.models[e.data.model]) : 0)
  for (const e of events) {
    if (e.type !== 'usage.recorded') continue
    if (!e.data.total) {
      open.push(e as JournalEvent<'usage.recorded'>)
      continue
    }
    const streamed = open.filter((t) => t.data.turn > 0)
    cost += e.data.costUsd ?? streamed.reduce((c, t) => c + priced(t), 0)
    turns += e.data.costUsd !== undefined ? e.data.turn : streamed.length
    open = []
  }
  cost += open.reduce((c, t) => c + priced(t), 0)
  turns += open.filter((t) => t.data.turn > 0).length
  return { costUsd: cost || undefined, turns: turns || undefined }
}

/** A real job made a fixture: its scan copied into fixtures/, and its profile, its brief with the notes the person
 *  left on it (what the model should have been from the start) and its approved result as the reference. */
export function benchFromJob(jobId: string, root = REPO, dir = join(REPO, 'fixtures')): string {
  const events = readJournal(join(root, 'jobs', jobId, 'journal.jsonl'))
  const of = <T extends JournalEvent['type']>(type: T) => events.filter((e) => e.type === type) as JournalEvent<T>[]
  const created = of('job.created')[0]
  if (!created) throw new Error(`no job ${jobId}`)
  const name = basename(created.data.source ?? created.data.scan, extname(created.data.source ?? created.data.scan)).replace(/[^\w.-]+/g, '_')
  const scan = join(dir, `${name}${extname(created.data.scan)}`)
  copyFileSync(created.data.scan, scan)
  const brief = of('job.brief_set').at(-1)?.data.text.trim()
  const notes = of('note.created').map((e) => `- ${e.data.text}`)
  const applied = new Set(of('note.resolved').filter((e) => e.data.outcome === 'applied').map((e) => e.data.noteId))
  const excuses = of('note.created')
    .filter((e) => applied.has(e.data.noteId) && e.data.anchor.kind === 'region')
    .flatMap((e) => (e.data.anchor.kind === 'region' ? [e.data.anchor, ...(e.data.anchor.also ?? [])].map((p) => ({ point: p.point, radius: p.radius, why: e.data.text })) : []))
  const result = resultReadings(events)
  const expect: Expectation = {
    profile: of('job.profile_set').at(-1)?.data.profile ?? created.data.profile,
    ...(brief || notes.length ? { brief: [brief, notes.length ? `What the person asked for on an earlier model of this part:\n${notes.join('\n')}` : ''].filter(Boolean).join('\n\n') } : {}),
    ...(excuses.length ? { excuses } : {}),
    reference: { ...result, ...journalSpend(events, loadConfig().pricing) },
  }
  const path = join(dir, 'expectations.json')
  const all = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  all[name] = expect
  writeFileSync(path, JSON.stringify(all, null, 2) + '\n')
  return scan
}

/** Two saved runs of the set side by side: the share within tolerance, the cost, the turns and the time, per fixture. */
export function compareRegress(before: { results: RegressResult[] }, after: { results: RegressResult[] }): string {
  const fmt = (v: number | null | undefined, unit: string, digits = 1) => (v === null || v === undefined ? '-' : `${v.toFixed(digits)}${unit}`)
  const delta = (a: number | null | undefined, b: number | null | undefined, unit: string, digits = 1) =>
    a === null || a === undefined || b === null || b === undefined ? '' : ` (${b - a >= 0 ? '+' : ''}${(b - a).toFixed(digits)}${unit})`
  const rows = after.results.map((b) => {
    const a = before.results.find((x) => x.fixture === b.fixture)
    const [ma, mb] = [a?.metrics, b.metrics]
    return [
      b.fixture,
      `${fmt(ma?.withinPct, ' %')} → ${fmt(mb?.withinPct, ' %')}${delta(ma?.withinPct, mb?.withinPct, ' %')}`,
      `${fmt(ma?.costUsd, ' $', 2)} → ${fmt(mb?.costUsd, ' $', 2)}${delta(ma?.costUsd, mb?.costUsd, ' $', 2)}`,
      `${ma?.turns ?? '-'} → ${mb?.turns ?? '-'}`,
      `${fmt(ma && ma.durationMs / 60_000, ' min')} → ${fmt(mb && mb.durationMs / 60_000, ' min')}`,
    ]
  })
  const head = ['fixture', 'within', 'cost', 'turns', 'time']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  return [head, ...rows].map((r) => r.map((c, i) => c.padEnd(widths[i])).join('  ')).join('\n')
}
