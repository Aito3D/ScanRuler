// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastRun, usageOf } from './util.ts'

const ev = (seq: number, data: object) => ({ seq, ts: '', type: 'usage.recorded', data }) as never
const usage = { input_tokens: 1_000_000, output_tokens: 0 }
const pricing = { currency: 'USD', models: { m: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } } }

test('a finished session counts at what the CLI reported, the running one at the configured price', () => {
  const u = usageOf([ev(1, { usage, model: 'm', turn: 1 }), ev(2, { usage, model: 'm', turn: 1, total: true, costUsd: 5 }), ev(3, { usage, model: 'm', turn: 1 })], pricing)
  assert.deepEqual([u.cost?.amount, u.estimated], [7, true])
  assert.equal(usageOf([ev(1, { usage, model: 'x', turn: 1 })], pricing).cost, null, 'no price, no guess')
})

test('the run in hand starts at the last start from the scan; a correction pass carries it on', () => {
  const started = (seq: number, mode: string) => ({ seq, ts: '', type: 'job.started', data: { mode, attempt: seq } }) as never
  const events = [started(1, 'fresh'), ev(2, { usage, model: 'm', turn: 1 }), started(3, 'fresh'), ev(4, { usage, model: 'm', turn: 1 }), started(5, 'correction'), ev(6, { usage, model: 'm', turn: 1 })]
  assert.deepEqual(lastRun(events).map((e: { seq: number }) => e.seq), [3, 4, 5, 6])
  assert.equal(usageOf(lastRun(events), pricing).cost?.amount, 4)
  assert.equal(usageOf(events, pricing).cost?.amount, 6)
  assert.equal(lastRun(events.slice(0, 2)).length, 2, 'one run: all of it')
})
