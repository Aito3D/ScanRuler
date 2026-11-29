// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/util.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { featureChange, snapAtOrAfter } from './util.ts'

test('an event is placed at the first snapshot at or after it, else the last', () => {
  const snaps = [{ seq: 3 }, { seq: 7 }, { seq: 12 }]
  assert.deepEqual([0, 3, 4, 7, 8, 12, 99].map((s) => snapAtOrAfter(snaps, s)), [0, 0, 1, 1, 2, 2, 2])
  assert.equal(snapAtOrAfter([], 5), 0)
})

test('a snapshot names the features it added and lost', () => {
  assert.deepEqual(featureChange([{ name: 'Base' }, { name: 'Hole' }], [{ name: 'Base' }, { name: 'Fillet' }, {}]), { added: ['Fillet'], removed: ['Hole'] })
  assert.deepEqual(featureChange(null, 'junk'), { added: [], removed: [] })
})
