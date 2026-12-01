// SPDX-License-Identifier: AGPL-3.0-only
// A snapshot's missing project made again from the nearest earlier one and the agent's changes after it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Journal } from '../src/journal.ts'
import { rebuildSnapshotProject, replayPlan } from '../src/rebuild.ts'
import type { Upstream } from '../src/upstream-adapter/index.ts'

const root = mkdtempSync(join(tmpdir(), 'eitri-rebuild-'))
const project = (name: string) => (writeFileSync(join(root, name), 'p'), join(root, name))

/** Snapshots 1 (project kept), 2 (project dropped), 3 (no project); agent calls between them. */
function journal(extra?: (j: Journal) => void) {
  const j = new Journal(join(mkdtempSync(join(root, 'job-')), 'journal.jsonl'))
  const snap = (n: number, proj: string | null, features: unknown = [{ name: 'Ring', status: 'ok' }]) => {
    const dir = join(root, `snap-${n}-${Math.random()}`)
    mkdirSync(dir)
    j.append('snapshot.created', { n, afterTool: 'x', dir, model: null, step: null, project: proj, features, metrics: null, scanPose: null })
  }
  const call = (tool: string, args: object, by: 'agent' | 'orchestrator' = 'agent') => j.append('tool.called', { id: 0, tool, args, by })
  j.append('job.started', { mode: 'fresh', attempt: 1 })
  call('reverse_feature_add', { kind: 'old' })
  snap(1, project('p1.scanruler'))
  call('reverse_feature_add', { kind: 'revolve' })
  call('reverse_feature_list', {})
  call('finish_job', { summary: 's' })
  call('reverse_body_compare', {}, 'orchestrator')
  snap(2, join(root, 'gone.scanruler'))
  extra?.(j)
  call('reverse_feature_update', { features: [{ feature: 'Ring', set: { angleDeg: 54 } }] })
  snap(3, null, [{ name: 'Ring', status: 'ok' }, { name: 'Groove', status: 'ok' }])
  return j
}
const changes = (tool: string) => tool !== 'reverse_feature_list'

test('the plan starts at the latest project still there and keeps only the agent’s changes after it', () => {
  const plan = replayPlan(journal().events(), 3, existsSync, changes)
  assert.equal(plan.fromN, 1, 'snapshot 2’s project is gone')
  assert.deepEqual(plan.calls.map((c) => c.tool), ['reverse_feature_add', 'reverse_feature_update'], 'no read, no Eitri tool, no orchestrator call, nothing before the project')
  assert.deepEqual(plan.calls[1].args, { features: [{ feature: 'Ring', set: { angleDeg: 54 } }] })
})

test('a correction pass carries the model on from its run’s end; a chosen snapshot restarts the chain there', () => {
  const pass = (j: Journal) => {
    j.append('job.finished', { status: 'needs_review', step: 'out.step', project: join(root, 'p1.scanruler'), durationMs: 1 })
    j.append('job.started', { mode: 'correction', attempt: 2 })
  }
  const plan = replayPlan(journal(pass).events(), 3, existsSync, changes)
  assert.deepEqual([plan.fromN, plan.calls.map((c) => c.tool)], [1, ['reverse_feature_add', 'reverse_feature_update']], 'the run’s end is the model as it stood: the replay goes on through it')
  const chosen = (j: Journal) => {
    j.append('job.result_chosen', { n: 1, step: 's1.step', project: join(root, 'p1.scanruler') })
    j.append('job.started', { mode: 'correction', attempt: 2 })
  }
  const again = replayPlan(journal(chosen).events(), 3, existsSync, changes)
  assert.deepEqual([again.fromN, again.calls.map((c) => c.tool)], [1, ['reverse_feature_update']], 'from the chosen snapshot, only the calls after the pass began')
})

test('the plan is refused across a fresh run or a reloaded app, and with no earlier project', () => {
  assert.throws(() => replayPlan(journal((j) => j.append('job.started', { mode: 'fresh', attempt: 2 })).events(), 3, existsSync, changes), /fresh run/)
  assert.throws(
    () => replayPlan(journal((j) => j.append('tool.result', { id: 0, tool: 'x', ok: false, ms: 1, text: 'lost\nEitri restarted the app and reloaded p', truncated: false, images: 0 })).events(), 3, existsSync, changes),
    /reloaded/,
  )
  assert.throws(() => replayPlan(journal().events(), 3, () => false, changes), /no project to start from/)
})

function fakeUpstream(features: unknown) {
  const done: string[] = []
  const up: Upstream = {
    tools: async () => [{ name: 'reverse_feature_list', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'reverse_feature_add', inputSchema: { type: 'object' } }, { name: 'reverse_feature_update', inputSchema: { type: 'object' } }],
    raw: async (tool) => (done.push(tool), { content: [{ type: 'text', text: '{}' }] }),
    call: async (tool, args: Record<string, any> = {}) => {
      done.push(tool)
      if (tool === 'project_load') return { loaded: args.path }
      if (tool === 'session_state') return { scan: {} }
      if (tool === 'reverse_feature_list') return { features }
      if (tool === 'project_save') return (writeFileSync(args.path, 'rebuilt'), { file: { path: args.path } })
      return {}
    },
    instructions: () => undefined,
    pids: () => [],
    close: async () => void done.push('close'),
  }
  return { up, done }
}

test('the rebuild replays the changes on the earlier project and saves it in the snapshot’s folder', async () => {
  const j = journal()
  const { up, done } = fakeUpstream([{ name: 'Ring', status: 'ok' }, { name: 'Groove', status: 'ok' }])
  const path = await rebuildSnapshotProject(j.events(), 3, async () => up)
  assert.ok(existsSync(path) && path.endsWith('project.scanruler'))
  assert.deepEqual(done.filter((t) => t.startsWith('reverse_feature_') || t === 'project_load' || t === 'close'), ['project_load', 'reverse_feature_add', 'reverse_feature_update', 'reverse_feature_list', 'close'])
})

test('a rebuild that gives other features is thrown away', async () => {
  const { up, done } = fakeUpstream([{ name: 'Ring', status: 'ok' }])
  await assert.rejects(rebuildSnapshotProject(journal().events(), 3, async () => up), /did not give the same features/)
  assert.equal(done.at(-1), 'close', 'the app is closed all the same')
})
