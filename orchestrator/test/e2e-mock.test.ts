// SPDX-License-Identifier: AGPL-3.0-only
// The whole Phase 1 path with the mock agent: headless tab, relay, build, STEP.
// Needs Chrome and the upstream build; skipped without them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeSyntheticFixtures } from '../src/fixtures.ts'
import { runJob } from '../src/run.ts'
import { REPO, checkUpstreamBuilt, findChrome } from '../src/upstream-adapter/index.ts'

const ready = (() => {
  try {
    checkUpstreamBuilt()
    findChrome()
    return true
  } catch {
    return false
  }
})()

test('a synthetic scan becomes a STEP through the mock agent, upstream untouched', { skip: !ready && 'needs Chrome and the upstream build', timeout: 300_000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'eitri-e2e-'))
  const [block] = writeSyntheticFixtures(join(tmp, 'fixtures'))
  const r = await runJob(block, { agent: 'mock', auth: 'subscription', maxTurns: 10, timeoutMin: 5, outbox: join(tmp, 'outbox') })
  assert.equal(r.status, 'done', r.error)
  assert.ok(r.step && existsSync(r.step))
  assert.match(readFileSync(r.step!, 'utf8').slice(0, 200), /ISO-10303-21/)
  assert.ok(r.project && existsSync(r.project))
  const changed = execFileSync('git', ['status', '--porcelain', '--', ':!orchestrator', ':!fixtures', ':!outbox', ':!docs-pilot', ':!graphify-out'], { cwd: REPO, encoding: 'utf8' })
  assert.equal(changed.trim(), '', 'no upstream file changed')
})
