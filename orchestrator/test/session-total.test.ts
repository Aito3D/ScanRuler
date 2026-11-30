// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionTotal } from '../src/run.ts'

const pricing = { currency: 'USD', models: { 'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 } } }
const own = { input_tokens: 8, output_tokens: 1120, cache_read_input_tokens: 314091, cache_creation_input_tokens: 6752, turns: 7, model: 'claude-fable-5-2' }
const killed = { usage: { input_tokens: 0, output_tokens: 0 }, turns: 0 }

test("the CLI's own total is kept as reported", () => {
  const t = sessionTotal({ usage: { input_tokens: 1, output_tokens: 2 }, model: 'claude-fable-5-2', turns: 3, costUsd: 0.5 }, own, pricing)
  assert.equal(t.costUsd, 0.5)
  assert.equal(t.turn, 3)
})

test('a process ended before its total is counted from its streamed turns, at the configured price', () => {
  const t = sessionTotal(killed, own, pricing)
  assert.equal(t.turn, 7)
  assert.equal(t.model, 'claude-fable-5-2')
  assert.equal(t.usage.cache_read_input_tokens, 314091)
  // What the CLI itself reported for these tokens on a bench job.
  assert.ok(Math.abs(t.costUsd! - 0.1752022) < 1e-9)
})

test('no price for the model: tokens kept, no cost guessed', () => {
  const t = sessionTotal(killed, { ...own, model: 'other' }, pricing)
  assert.equal(t.costUsd, undefined)
  assert.equal(t.turn, 7)
})
