// SPDX-License-Identifier: AGPL-3.0-only
// The model judged against the exit criteria, with a fake upstream; and the
// worker-thread mesh runs that measure the scan-to-model deviation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binaryStl, block } from '../src/fixtures.ts'
import { decodeMesh, loadScanMesh } from '../src/mesh.ts'
import { made, runningMeshTasks } from '../src/mesh-worker.ts'
import { validate } from '../src/validate.ts'
import type { Upstream } from '../src/upstream-adapter/index.ts'
import type { Criteria } from '../../shared/src/journal.ts'

const criteria: Criteria = { tolerance: 0.1, minWithinPct: 90, maxDeviation: 0.3, maxVolumeErrorPct: 2 }

function fakeUp(answers: Record<string, (args: any) => unknown>): { up: Upstream; calls: [string, any][] } {
  const calls: [string, any][] = []
  const up = {
    call: async (tool: string, args: any = {}) => {
      calls.push([tool, args])
      const a = answers[tool]
      if (!a) throw new Error(`refused ${tool}`)
      return a(args)
    },
  } as unknown as Upstream
  return { up, calls }
}

test('no body: the bodies criterion fails and nothing is measured or written', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-validate-'))
  const { up, calls } = fakeUp({ reverse_build: () => ({ bodies: [], features: [{ name: 'Sketch1', kind: 'sketch' }] }) })
  const v = await validate(up, { jobDir, scanPath: '/none.stl', criteria, label: 'final-1' })
  assert.deepEqual(calls, [['reverse_build', { features: true }]])
  assert.equal(v.met, false)
  assert.deepEqual(v.metrics, { bodies: 0, tolerance: 0.1, withinPct: undefined, rms: undefined, p95: undefined, volumeErrorPct: undefined })
  assert.deepEqual(v.failed.map((f) => f.criterion), ['bodies', 'within', 'deviation', 'volume'])
  assert.deepEqual(v.review.features, [{ name: 'Sketch1', kind: 'sketch' }])
  assert.equal(existsSync(join(jobDir, 'validations')), false)
})

test('places the person excused leave the criteria, and their volume leaves the volume error', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-validate-'))
  const { up } = fakeUp({
    reverse_build: () => ({ bodies: [{}], features: [] }),
    reverse_body_review: () => ({
      score: { withinT: 95, rms: 0.05, p95: 0.08 },
      // model volume = 100 × 200 / 2 = 10000 mm³
      volume: { excess: { share: 2, volume: 200 }, missing: { share: 1, volume: 100 } },
      byFeature: [],
      places: [
        { kind: 'excess', mm3: 150, maxDepth: 1.5, at: [10, 0, 0], face: { madeBy: 'Tab' } },
        { kind: 'missing', mm3: 5, maxDepth: 0.2, at: [50, 50, 50] },
      ],
    }),
    // reverse_export_stl refused: no model mesh, so no p99
  })
  const v = await validate(up, { jobDir, scanPath: '/none.stl', criteria, label: 'final-1', excuses: { regions: [{ point: [10, 0, 1], radius: 2, why: 'note n1' }], features: [], deliberate: [] } })
  assert.equal(v.metrics.withinPct, 95)
  assert.ok(Math.abs((v.metrics.volumeErrorPct ?? NaN) - 1.5) < 1e-9, `3 % less 150 mm³ of 10000: ${v.metrics.volumeErrorPct}`)
  assert.equal(v.metrics.worstPlace, 0.2, 'from the places still held only')
  assert.deepEqual(v.metrics.excused, [{ kind: 'excess', mm3: 150, maxDepth: 1.5, at: [10, 0, 0], why: 'note n1' }])
  assert.deepEqual(v.review.places.map((p) => p.kind), ['missing'])
  assert.equal(v.metrics.p99, undefined)
  assert.deepEqual(v.failed.map((f) => f.criterion), ['deviation'])
})

test('the excused volume never takes the volume error below zero', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-validate-'))
  const { up } = fakeUp({
    reverse_build: () => ({ bodies: [{}] }),
    reverse_body_review: () => ({ score: { withinT: 99 }, volume: { excess: { share: 0.5, volume: 50 }, missing: { share: 0, volume: 0 } }, places: [{ kind: 'excess', mm3: 900, at: [0, 0, 0] }] }),
  })
  const v = await validate(up, { jobDir, scanPath: '/none.stl', criteria, label: 'x', excuses: { regions: [], features: [], deliberate: [{ at: [1, 0, 0], why: 'broken' }] } })
  assert.equal(v.metrics.volumeErrorPct, 0)
  assert.equal(v.metrics.worstPlace, 0)
})

test('with a model mesh, the deviation at the 99th percentile is measured scan to model', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-validate-'))
  const scanPath = join(jobDir, 'scan.stl')
  writeFileSync(scanPath, binaryStl(block(40, 20, 12, 4)))
  const { up } = fakeUp({
    reverse_build: () => ({ bodies: [{}] }),
    reverse_body_review: () => ({ score: { withinT: 100, rms: 0, p95: 0 }, volume: { excess: { share: 0, volume: 0 }, missing: { share: 0, volume: 0 } }, places: [] }),
    // The model 0.2 shorter in z: the scan's top lies 0.2 outside it.
    reverse_export_stl: ({ path }) => (writeFileSync(path, binaryStl(block(40, 20, 11.8, 4))), { file: { path } }),
    session_state: () => ({ scan: {} }),
  })
  const v = await validate(up, { jobDir, scanPath, criteria, label: 'final-1' })
  assert.equal(existsSync(join(jobDir, 'validations', 'final-1')), false, 'read once for the p99, then given back')
  assert.ok(existsSync(join(jobDir, 'scan-mesh.bin')))
  assert.ok(Math.abs((v.metrics.p99 ?? NaN) - 0.2) < 1e-4, `p99 ${v.metrics.p99}`)
  assert.equal(v.met, true, 'p99 0.2 is within the 0.3 limit')
})

test('mesh runs: written once, shared while running, an existing file is not made again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-meshrun-'))
  const scanPath = join(dir, 'scan.stl')
  writeFileSync(scanPath, binaryStl(block(10, 10, 10, 5)))
  const out = join(dir, 'scan-mesh.bin')
  const a = made(out, { kind: 'scan', scanPath })
  const b = made(out, { kind: 'scan', scanPath })
  assert.equal(runningMeshTasks().length, 1, 'one run for both asks')
  assert.deepEqual(await Promise.all([a, b]), [out, out])
  assert.equal(runningMeshTasks().length, 0)
  assert.deepEqual(decodeMesh(readFileSync(out)).positions, loadScanMesh(scanPath).positions)
  assert.equal(existsSync(`${out}.part`), false, 'written atomically')
  // Already there: answered without a worker, whatever the task says.
  assert.equal(await made(out, { kind: 'scan', scanPath: join(dir, 'gone.stl') }), out)
})

test('a mesh run that fails rejects, leaves no file, and can be asked again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-meshrun-'))
  const out = join(dir, 'scan-mesh.bin')
  await assert.rejects(made(out, { kind: 'scan', scanPath: join(dir, 'missing.stl') }))
  assert.equal(existsSync(out), false)
  assert.equal(runningMeshTasks().length, 0)
  // Asked again with nothing changed: the failure is remembered, no worker is spawned to fail again.
  const again = made(out, { kind: 'scan', scanPath: join(dir, 'missing.stl') })
  assert.equal(runningMeshTasks().length, 0)
  await assert.rejects(again)
  writeFileSync(join(dir, 'missing.stl'), binaryStl(block(10, 10, 10, 5)))
  assert.equal(await made(out, { kind: 'scan', scanPath: join(dir, 'missing.stl') }), out)
})

test('an unmodelled 20 mm boss fails the deviation, read as the reach, not as the small p99 of the rest', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-validate-'))
  const scanPath = join(jobDir, 'scan.stl')
  // The scan stands 20 mm taller than the model: its top is far beyond the 5 mm reach.
  writeFileSync(scanPath, binaryStl(block(40, 20, 32, 4)))
  const { up } = fakeUp({
    reverse_build: () => ({ bodies: [{}] }),
    reverse_body_review: () => ({ score: { withinT: 100, rms: 0, p95: 0 }, volume: { excess: { share: 0, volume: 0 }, missing: { share: 0, volume: 0 } }, places: [] }),
    reverse_export_stl: ({ path }) => (writeFileSync(path, binaryStl(block(40, 20, 12, 4))), { file: { path } }),
    session_state: () => ({ scan: {} }),
  })
  const v = await validate(up, { jobDir, scanPath, criteria: { ...criteria, maxDeviation: 6 }, label: 'boss' })
  assert.equal(v.met, false, 'even with a limit above the reach')
  assert.equal(v.metrics.p99, 5)
  assert.deepEqual(v.failed, [{ criterion: 'deviation', value: 5, limit: 6 }])
  assert.equal(JSON.parse(JSON.stringify(v.metrics)).p99, 5, 'journalled as a number')
})

test('a scan Eitri cannot measure leaves the deviation unread: the criterion fails, validate does not throw', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'eitri-validate-'))
  const scanPath = join(jobDir, 'scan.3mf')
  writeFileSync(scanPath, 'not a mesh Eitri reads')
  const { up } = fakeUp({
    reverse_build: () => ({ bodies: [{}] }),
    reverse_body_review: () => ({ score: { withinT: 100, rms: 0, p95: 0 }, volume: { excess: { share: 0, volume: 0 }, missing: { share: 0, volume: 0 } }, places: [] }),
    reverse_export_stl: ({ path }) => (writeFileSync(path, binaryStl(block(40, 20, 12, 4))), { file: { path } }),
    session_state: () => ({ scan: {} }),
  })
  const v = await validate(up, { jobDir, scanPath, criteria, label: 'x' })
  assert.equal(v.metrics.p99, undefined)
  assert.deepEqual(v.failed, [{ criterion: 'deviation', value: null, limit: 0.3 }])
})
