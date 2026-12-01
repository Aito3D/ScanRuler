// SPDX-License-Identifier: AGPL-3.0-only
// Fourth audit, from 81 real runs: a reload that is still advancing is waited for, a spot of a few mm³ fails no
// part, credit run dry carries on from the model, a scan two jobs name stays, sessions without a total are counted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../src/journal.ts'
import { creditRequeueMode, Queue } from '../src/queue.ts'
import { loadConfig } from '../src/config.ts'
import { apiSpendSince, journalSpend } from '../src/billing.ts'
import { farFromLimit, minPlaceMm3, placeCounts, STALL_CHECKPOINTS, STALL_HAND_OVER } from '../src/core/criteria.ts'
import { majorPlaces, waitIdle } from '../src/upstream-adapter/index.ts'
import { claudeArgs } from '../src/agent.ts'

const NO_LOCAL = '/nonexistent/eitri/config.local.json'
const tmp = (p: string) => mkdtempSync(join(tmpdir(), `eitri-${p}-`))

test('a reload still advancing step by step is waited for; one stuck on a step is given up on', async () => {
  const busy = (answers: (string | null)[]) => {
    let i = 0
    return { call: async () => ({ busy: answers[Math.min(i++, answers.length - 1)] }) }
  }
  // Six steps of 20 ms each against a 50 ms stall limit: longer than the limit in all, never stuck.
  await waitIdle(busy([...[1, 2, 3, 4, 5, 6].flatMap((n) => [`step ${n}, 0 s so far`, `step ${n}, 1 s so far`]), null]), 50, 10)
  // The seconds counting up on one same step are not progress.
  await assert.rejects(waitIdle(busy(Array.from({ length: 50 }, (_, n) => `step 20, ${n} s so far`)), 50, 10), /same step: step 20/)
})

test('a deep place of a few mm³ fails no part and is not sent back to the agent; a small hole not made still is', () => {
  assert.equal(minPlaceMm3(1), 8)
  assert.equal(placeCounts({ mm3: 3 }, 1), false, 'a 3 mm³ spot on a cast part (the real 97 % job)')
  assert.equal(placeCounts({ mm3: 14 }, 1), true, 'a Ø3 hole through 2 mm')
  assert.equal(placeCounts({}, 1), true, 'no volume read: held')
  const place = (mm3: number, maxDepth: number) => ({ kind: 'missing', mm3, maxDepth, maker: null })
  const review = { bodies: 1, byFeature: [], features: [], places: [place(3, 2.5), place(14, 1.2), place(500, 0.4)] }
  assert.deepEqual(majorPlaces(review, 1).map((p) => p.mm3), [14], 'deep and large enough only')
})

test('correction passes are not tried more than 5 points under the share within', () => {
  const c = { tolerance: 0.3, minWithinPct: 80, maxDeviation: 1, maxVolumeErrorPct: 5 }
  assert.equal(farFromLimit({ withinPct: 74.9 }, c), true)
  assert.equal(farFromLimit({ withinPct: 75 }, c), false)
  assert.equal(farFromLimit({ withinPct: 95 }, c), false, 'a part failing on a place alone is corrected')
  assert.equal(farFromLimit({}, c), false, 'unread: not judged')
  assert.ok(STALL_HAND_OVER > STALL_CHECKPOINTS, 'told first, held later')
})

test('credit run dry: a run that exported a model carries on from it, one that built nothing starts from the scan', () => {
  assert.equal(creditRequeueMode('fresh', true), 'correction')
  assert.equal(creditRequeueMode('fresh', false), 'fresh')
  assert.equal(creditRequeueMode('correction', false), 'correction')
})

test('deleting a job leaves a taken scan another job still names', () => {
  const root = tmp('shared-scan')
  const q = new Queue({ agent: 'mock', auth: 'subscription', root, config: loadConfig(NO_LOCAL) })
  const taken = join(root, 'inbox', 'taken')
  mkdirSync(taken, { recursive: true })
  const scan = join(taken, 'part.stl')
  writeFileSync(scan, 'solid')
  const [a, b] = [q.add(scan, 'part.stl'), q.add(scan, 'part.stl')]
  for (const id of [a, b]) new Journal(join(root, 'jobs', id, 'journal.jsonl')).append('job.failed', { error: 'x', durationMs: 0 })
  q.remove(a)
  assert.equal(existsSync(scan), true, 'b still names it')
  q.remove(b)
  assert.equal(existsSync(scan), false, 'the last job takes it away')
})

test('a session killed before its total is counted at the configured price, in the credit left and the job cost', () => {
  const j = new Journal(join(tmp('lost'), 'journal.jsonl'))
  const usage = { input_tokens: 1_000_000, output_tokens: 0 }
  const pricing = { currency: 'USD', models: { m: { input: 2, output: 0, cacheRead: 0, cacheWrite: 0 } } }
  j.append('job.started', { mode: 'fresh', attempt: 1, auth: 'api_key' })
  // Killed: three turns, no total.
  for (let i = 1; i <= 3; i++) j.append('usage.recorded', { usage, model: 'm', turn: i })
  j.append('agent.switched', { model: 'm', auth: 'api_key' })
  j.append('job.recovered', { fromSnapshot: null, project: null })
  j.append('usage.recorded', { usage, model: 'm', turn: 1 })
  j.append('usage.recorded', { usage, model: 'm', turn: 1, total: true, costUsd: 5 })
  // Under way: one turn, no total yet.
  j.append('usage.recorded', { usage, model: 'm', turn: 2 })
  assert.equal(apiSpendSince(j.events(), '2000-01-01', pricing), 6 + 5 + 2)
  assert.equal(apiSpendSince(j.events(), '2000-01-01'), 5, 'without prices, as before: totals only')
  assert.deepEqual(journalSpend(j.events(), pricing), { costUsd: 6 + 5 + 2, turns: 3 + 1 + 1 })
})

test('the agent runs at the configured effort, or the CLI default when none is set', () => {
  const o = { kind: 'claude' as const, mcpConfigPath: '/m.json', systemPrompt: 's', task: 't', cwd: '/', transcriptPath: '/t', auth: 'subscription' as const, maxTurns: 1, timeoutMs: 1 }
  assert.equal(claudeArgs(o).includes('--effort'), false)
  assert.deepEqual(claudeArgs({ ...o, effort: 'medium' }).slice(-2), ['--effort', 'medium'])
})
