// SPDX-License-Identifier: AGPL-3.0-only
// Analysis, plan, exit criteria, the correction pass, budgets and the report, with
// the mock agent on the plate with a Ø10 hole.
// Needs Chrome and the upstream build; skipped without them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binaryStl, syntheticFixtures } from '../src/fixtures.ts'
import { loadConfig, type Config } from '../src/config.ts'
/** No config.local.json: the tests judge by the repository's defaults, not the developer's own settings. */
const NO_LOCAL = '/nonexistent/eitri/config.local.json'
import { readJournal, type JournalEvent } from '../src/journal.ts'
import { runJob } from '../src/run.ts'
import { checkUpstreamBuilt, findChrome } from '../src/upstream-adapter/index.ts'

const ready = (() => {
  try {
    checkUpstreamBuilt()
    findChrome()
    return true
  } catch {
    return false
  }
})()
const skip = !ready && 'needs Chrome and the upstream build'

async function run(env: Record<string, string>, budgets: Partial<Config['budgets']> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'eitri-guard-'))
  const scan = join(root, 'plate-hole.stl')
  writeFileSync(scan, binaryStl(syntheticFixtures().find((f) => f.name === 'plate-hole')!.tris))
  const base = loadConfig(NO_LOCAL)
  const config = { ...base, budgets: { ...base.budgets, ...budgets } }
  const r = await runJob(scan, { agent: 'mock', auth: 'subscription', root, config, agentEnv: env })
  return { r, events: readJournal(join(r.jobDir, 'journal.jsonl')) }
}
const of = <T extends JournalEvent['type']>(events: JournalEvent[], type: T) => events.filter((e) => e.type === type) as JournalEvent<T>[]

test('analysis, plan, hand-over checks, the STEP judged, and the report', { skip, timeout: 300_000 }, async () => {
  const { r, events } = await run({ EITRI_MOCK_HOLE: '10', EITRI_MOCK_LABEL_WRONG: '1' })
  assert.equal(r.status, 'done', r.error)
  const [analysis] = of(events, 'analysis.created')
  assert.equal(analysis.data.graph.cylinders.length, 1)
  assert.equal(analysis.data.graph.cylinders[0].kind, 'hole')
  assert.equal(of(events, 'plan.created')[0].data.by, 'mock')
  const finals = of(events, 'validation.result').filter((e) => e.data.phase === 'final')
  assert.equal(finals.at(-1)!.data.met, true)
  assert.equal(finals.at(-1)!.data.metrics.stepParts, 1, 'the exported STEP read back: one solid')
  assert.equal(finals.at(-1)!.data.metrics.stepOk, true)
  assert.equal(of(events, 'job.finished')[0].data.criteriaMet, true)
  assert.equal(of(events, 'correction.tried').length, 0, 'no numeric refit pass')
  assert.equal(of(events, 'agent.ended').length, 1, 'no second agent session was needed')
  assert.ok(of(events, 'validation.result').some((e) => e.data.phase === 'checkpoint'), 'checkpoints are validated too')
  const report = readFileSync(join(r.outDir, 'report.md'), 'utf8')
  assert.match(report, /Terminée/)
  const handovers = of(events, 'tool.result').filter((e) => e.data.tool === 'finish_job').map((e) => e.data.ok)
  assert.deepEqual(handovers, [false, true], 'sent back once for the misnamed feature')
  assert.doesNotMatch(report, /non indiqué/, 'every feature of the model is labelled')
  assert.ok(existsSync(join(r.outDir, 'report.json')))
})

test('a structural error goes to the agent once, then to review when the corrections run out', { skip, timeout: 400_000 }, async () => {
  const { r, events } = await run({ EITRI_MOCK_HOLE: '8' }, { maxCorrectionIterations: 1 })
  assert.equal(r.status, 'needs_review')
  assert.equal(of(events, 'agent.ended').length, 2, 'one agent pass for what numbers could not fix')
  assert.ok(of(events, 'budget.exceeded').some((e) => e.data.what === 'corrections'))
  const end = of(events, 'job.finished')[0]
  assert.match(end.data.reason ?? '', /criteria not met: .*deviation/)
  assert.match(readFileSync(join(r.outDir, 'report.md'), 'utf8'), /Écart au 99e centile .* ✗/)
})

test('a model far under the share within is built once more from the scan, with no correction pass, the better model kept', { skip, timeout: 600_000 }, async () => {
  // The mock's model is more than 5 points under the share within: no correction pass is tried on it. Its second
  // build is the same model, so the first is kept and the corrections stop there, with budget left.
  const { r, events } = await run({ EITRI_MOCK_HOLE: '8' }, { maxCorrectionIterations: 3 })
  assert.equal(r.status, 'needs_review')
  const said = of(events, 'progress.reported').map((e) => e.data.message)
  assert.ok(said.some((m) => /modelled again from the scan/.test(m)), 'the build from the scan again')
  assert.ok(said.some((m) => /first model measures better .*: kept/.test(m)), 'a tie keeps the first')
  assert.ok(said.some((m) => /corrections stop here/.test(m)))
  assert.equal(of(events, 'agent.ended').length, 2, 'build, the build again: no correction pass')
  assert.equal(of(events, 'budget.exceeded').filter((e) => e.data.what === 'corrections').length, 0)
  const iterations = of(events, 'validation.result').filter((e) => e.data.phase === 'final').map((e) => e.data.iteration)
  assert.deepEqual([...new Set(iterations)], [0, 1], 'the build, the build again: no further iteration')
})

test('a run past its wall-clock budget is told to hand over and never ends done', { skip, timeout: 300_000 }, async () => {
  const { r, events } = await run({ EITRI_MOCK_HOLE: '10', EITRI_MOCK_DELAY_MS: '1500' }, { maxWallClockMin: 0.15 })
  // With a solid built it is to review; with none yet, failed. Never done.
  assert.notEqual(r.status, 'done')
  assert.ok(of(events, 'budget.exceeded').some((e) => e.data.what === 'wall_clock'))
  assert.ok(of(events, 'agent.ended').length === 1, 'no correction pass past the budget')
})
