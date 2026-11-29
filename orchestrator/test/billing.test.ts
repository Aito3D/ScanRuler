// SPDX-License-Identifier: AGPL-3.0-only
// API credit left: the balance entered, less what runs on API credits cost since.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../src/journal.ts'
import { apiSpendSince, creditsLeft, readBilling, writeBilling } from '../src/billing.ts'

const usage = { input_tokens: 1, output_tokens: 1 }

test('only runs on API credits, after the balance was entered, count', () => {
  const root = mkdtempSync(join(tmpdir(), 'eitri-billing-'))
  const j = new Journal(join(root, 'jobs', 'a', 'journal.jsonl'))
  j.append('job.created', { jobId: 'a', scan: '/s.stl', units: 'mm' })
  j.append('job.started', { mode: 'fresh', attempt: 1, auth: 'subscription' })
  j.append('usage.recorded', { usage, turn: 5, total: true, costUsd: 9 })
  j.append('job.started', { mode: 'correction', attempt: 2, auth: 'api_key' })
  j.append('usage.recorded', { usage, turn: 1, costUsd: 100 })
  j.append('usage.recorded', { usage, turn: 3, total: true, costUsd: 2.5 })
  assert.equal(apiSpendSince(j.events(), '2000-01-01'), 2.5, 'subscription runs and per-turn lines do not count')
  // Switched mid-run: each process's total goes to what it ran on.
  j.append('agent.switched', { model: null, auth: 'subscription' })
  j.append('usage.recorded', { usage, turn: 2, total: true, costUsd: 7 })
  assert.equal(apiSpendSince(j.events(), '2000-01-01'), 2.5, 'nothing after a switch to the subscription')
  assert.equal(apiSpendSince(j.events(), '2999-01-01'), 0, 'nor what came before the balance')
  assert.equal(creditsLeft(root), null, 'no balance entered, nothing to say')
  writeBilling(root, { defaultAuth: 'api_key', credits: { balanceUsd: 200, asOf: '2000-01-01T00:00:00Z' } })
  assert.deepEqual(creditsLeft(root), { balanceUsd: 200, asOf: '2000-01-01T00:00:00Z', spentUsd: 2.5, leftUsd: 197.5 })
  assert.equal(readBilling(root).defaultAuth, 'api_key')
})
