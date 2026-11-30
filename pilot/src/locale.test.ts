// SPDX-License-Identifier: AGPL-3.0-only
// node --test pilot/src/locale.test.ts
// The pilot ships in English only, so these check the one table: nothing empty, every
// phrase built from its arguments, and the keys other modules look strings up by.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { t } from './locale.ts'
import { queueChange, type JobSummary } from './useJournal.ts'

/** Every leaf of the table, by its path. */
function leaves(o: unknown, path = 't'): [string, unknown][] {
  if (typeof o === 'string' || typeof o === 'function') return [[path, o]]
  assert.ok(o && typeof o === 'object', `${path} is a string, a phrase or a group`)
  return Object.entries(o).flatMap(([k, v]) => leaves(v, `${path}.${k}`))
}

/** A phrase called with sample arguments: strings first, then numbers, then lists, whichever it takes. */
function sample(f: (...a: never[]) => unknown): unknown {
  for (const arg of ['7', 7, [1, 2, 3]]) {
    try {
      return (f as (...a: unknown[]) => unknown)(...Array.from({ length: Math.max(f.length, 1) }, () => arg))
    } catch {
      // The next kind of argument.
    }
  }
  throw new Error('no sample argument fits')
}

test('no string is empty or padded, and every phrase reads as text', () => {
  const all = leaves(t)
  assert.ok(all.length > 200, `${all.length} strings`)
  for (const [path, v] of all) {
    // The queue table's actions column has no heading on purpose: its buttons say what they do.
    if (path === 't.queue.actionsCol') continue
    const s = typeof v === 'function' ? sample(v as never) : v
    assert.equal(typeof s, 'string', path)
    assert.ok((s as string).trim().length > 0, `${path} is empty`)
    assert.equal(s, (s as string).trim(), `${path} has spaces at its ends`)
    assert.doesNotMatch(s as string, /undefined|NaN|\[object|\{\w+\}/, `${path} left a placeholder: ${s}`)
  }
})

test('phrases put in what they are given, and count right', () => {
  assert.equal(t.tools.anglePoint(2), 'Angle: click point 2 of 3 (the corner).')
  assert.equal(t.tools.anglePoint(3), 'Angle: click point 3 of 3.')
  assert.equal(t.tools.probeLabel('1, 2, 3', null, 'scan'), 'scan (1, 2, 3)')
  assert.equal(t.tools.probeLabel('1, 2, 3', '0.12', 'model'), 'model (1, 2, 3) · deviation 0.12 mm')
  assert.equal(t.toolRun(1), '1 tool call')
  assert.equal(t.toolRun(2), '2 tool calls')
  assert.equal(t.picked([1.26, -3, 0]), 'point (1.3, -3.0, 0.0)')
  assert.equal(t.feed.finished('Done'), 'Job done')
  assert.equal(t.feed.finished('Done', false), 'Job done, exit criteria not met', 'accepted by the person, short of its criteria')
  assert.equal(t.feed.recovered(null), 'Recovered from the scan')
  assert.equal(t.feed.recovered(4), 'Recovered from snapshot 4')
})

test('the keys other modules look strings up by are all there', () => {
  // The view cube's six faces, each its own word.
  const cube = Object.values(t.cube)
  assert.deepEqual(Object.keys(t.cube).sort(), ['nx', 'ny', 'nz', 'px', 'py', 'pz'])
  assert.equal(new Set(cube).size, 6)
  // The standard views the 3D view offers.
  for (const v of ['top', 'front', 'right', 'iso']) assert.ok(t.tools.views[v], `view ${v}`)
  for (const s of ['queued', 'running', 'paused', 'needs_review', 'done', 'failed'] as const) assert.ok(t.status[s], `status ${s}`)
  for (const s of ['ingest', 'analyze', 'plan', 'build', 'validate', 'correct', 'export'] as const) assert.ok(t.stage[s], `stage ${s}`)
  // A cancel shown before the server has it uses the reason the window words.
  const [cancelled] = queueChange({ action: 'cancel', jobId: 'a' })([{ jobId: 'a', status: 'queued', position: 0, endReason: null } as JobSummary])
  assert.ok(t.reasons[cancelled.endReason!], cancelled.endReason!)
})
