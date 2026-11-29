// SPDX-License-Identifier: AGPL-3.0-only
// The upstream contract against a live tab: what moved after an upstream merge.
// Needs Chrome and the upstream build; skipped without them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binaryStl, syntheticFixtures } from '../src/fixtures.ts'
import { checkUpstreamBuilt, findChrome } from '../src/upstream-adapter/index.ts'
import { checkContract } from '../src/upstream-adapter/contract.ts'

const ready = (() => {
  try {
    checkUpstreamBuilt()
    findChrome()
    return true
  } catch {
    return false
  }
})()

test('upstream still offers every tool, parameter, answer field and guide Eitri relies on', { skip: !ready && 'needs Chrome and the upstream build', timeout: 300_000 }, async () => {
  const scan = join(mkdtempSync(join(tmpdir(), 'eitri-contract-')), 'plate-hole.stl')
  writeFileSync(scan, binaryStl(syntheticFixtures().find((f) => f.name === 'plate-hole')!.tris))
  const { items } = await checkContract(scan)
  const broken = items.filter((i) => !i.ok)
  assert.deepEqual(broken, [], broken.map((b) => `${b.item}: ${b.detail ?? 'failed'}`).join('\n'))
  assert.ok(items.length > 40, `${items.length} items checked`)
})
