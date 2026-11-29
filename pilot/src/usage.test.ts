// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usageOf } from './util.ts'

const ev = (seq: number, data: object) => ({ seq, ts: '', type: 'usage.recorded', data }) as never
const usage = { input_tokens: 1_000_000, output_tokens: 0 }
const pricing = { currency: 'USD', models: { m: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } } }

test('a finished session counts at what the CLI reported, the running one at the configured price', () => {
  const u = usageOf([ev(1, { usage, model: 'm', turn: 1 }), ev(2, { usage, model: 'm', turn: 1, total: true, costUsd: 5 }), ev(3, { usage, model: 'm', turn: 1 })], pricing)
  assert.deepEqual([u.cost?.amount, u.estimated], [7, true])
  assert.equal(usageOf([ev(1, { usage, model: 'x', turn: 1 })], pricing).cost, null, 'no price, no guess')
})
