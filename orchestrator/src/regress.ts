// SPDX-License-Identifier: AGPL-3.0-only
// The end-to-end regression set: every fixture through the whole pipeline, its
// outcome checked against what is expected of it, its metrics tabled. With the
// mock agent it costs nothing and checks the plumbing (analysis, validation,
// export, report); with Claude it checks the modelling. Runs in a temporary
// root so the regression jobs stay out of jobs/; the summary goes to
// outbox/regress/<time>.json.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import type { JournalEvent } from '../../shared/src/journal.ts'
import { loadConfig, type Config } from './config.ts'
import { writeSyntheticFixtures } from './fixtures.ts'
import { readJournal } from './journal.ts'
import { readMetrics, type RunMetrics } from './metrics.ts'
import { SCAN_EXTENSIONS } from './queue.ts'
import { runJob } from './run.ts'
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

export async function regress(o: { agent: 'mock' | 'claude'; only?: string; config?: Config; log?: (s: string) => void }): Promise<RegressResult[]> {
  const config = o.config ?? loadConfig()
  const results: RegressResult[] = []
  for (const f of fixtureSet().filter((x) => !o.only || x.name.includes(o.only))) {
    const root = mkdtempSync(join(tmpdir(), 'eitri-regress-'))
    o.log?.(`${f.name}: running (${o.agent})`)
    try {
      const r = await runJob(f.path, { agent: o.agent, auth: config.auth.mode, root, config, profile: f.expect.profile, agentEnv: o.agent === 'mock' ? f.expect.mockEnv : undefined })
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
      const ok = checks.every((c) => c.ok)
      o.log?.(`${f.name}: ${ok ? 'ok' : 'FAILED'} (${r.status})`)
      results.push({ fixture: f.name, ok, checks, metrics })
    } finally {
      // Each run's scan copy, snapshots and projects: tens of MB a fixture, read above.
      rmSync(root, { recursive: true, force: true })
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
      m?.withinPct === null || m?.withinPct === undefined ? '-' : `${m.withinPct.toFixed(1)} %`,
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

export function saveRegress(results: RegressResult[], agent: string): string {
  const dir = join(REPO, 'outbox', 'regress')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${agent}.json`)
  writeFileSync(path, JSON.stringify({ agent, results }, null, 2))
  return path
}
