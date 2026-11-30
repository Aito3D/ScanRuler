// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentMayCall, agentTools, batchedTools, briefText, changesModel, majorPlaces, plannerInput, refusedInCall, saveProject, type Upstream, type UpstreamTool } from '../src/upstream-adapter/index.ts'

const tool = (name: string, readOnly: boolean): UpstreamTool => ({ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: readOnly } })
const tools = [
  tool('reverse_feature_add', false),
  tool('reverse_feature_list', true),
  tool('reverse_export_step', false),
  tool('scan_open', false),
  tool('mesh_cut', false),
  tool('scanruler_wait', false),
  tool('scanruler_batch', false),
]
const byName = new Map(tools.map((t) => [t.name, t]))

test('the agent is offered modelling tools, not file or session ones', () => {
  assert.deepEqual(agentTools(tools).map((t) => t.name), ['reverse_feature_add', 'reverse_feature_list', 'scanruler_wait', 'scanruler_batch'])
  assert.ok(!agentMayCall('reverse_export_step'))
  assert.ok(!agentMayCall('scan_open'))
  assert.ok(!agentMayCall('mesh_cut'))
})

test('a snapshot follows calls that may change the model', () => {
  assert.ok(changesModel('reverse_feature_add', {}, byName))
  assert.ok(!changesModel('reverse_feature_list', {}, byName))
  assert.ok(!changesModel('scanruler_wait', {}, byName))
  assert.ok(changesModel('scanruler_batch', { calls: [{ tool: 'reverse_feature_list' }, { tool: 'reverse_feature_add' }] }, byName))
  assert.ok(!changesModel('scanruler_batch', { calls: JSON.stringify([{ tool: 'reverse_feature_list' }]) }, byName))
})

test('batched tool names are read from a plain list only; a JSON string or a file is refused', () => {
  const job = '/jobs/j1'
  assert.deepEqual(batchedTools({ calls: [{ tool: 'scan_open' }] }), ['scan_open'])
  assert.deepEqual(batchedTools({ calls: '[{"tool":"scan_open"}]' }), [])
  assert.deepEqual(refusedInCall('scanruler_batch', { calls: [{ tool: 'reverse_feature_add', arguments: {} }] }, job), [])
  assert.deepEqual(refusedInCall('scanruler_batch', { calls: [{ tool: 'scan_open' }, { tool: 'scanruler_batch', arguments: { calls: [{ tool: 'session_reset' }] } }] }, job), ['scan_open', 'session_reset'])
  for (const args of [{ calls: '{"calls":[{"tool":"scan_open"}]}' }, { calls: '[]' }, { file: '/jobs/j1/agent/calls.json' }, { calls: [], file: '/jobs/j1/agent/calls.json' }, { calls: [{ arguments: {} }] }, { calls: [null] }, {}])
    assert.equal(refusedInCall('scanruler_batch', args, job).length, 1, JSON.stringify(args))
  assert.deepEqual(refusedInCall('reverse_feature_list', { path: '/jobs/j1/agent/a/b.json' }, job), [])
  assert.equal(refusedInCall('reverse_feature_list', { path: '/jobs/j1/agent' }, job).length, 1, 'the folder itself is no file')
  // The rest of the job's folder is Eitri's: the journal, the inbox, runtime.json, the proxy's config, the snapshots.
  for (const p of ['/jobs/j1/journal.jsonl', '/jobs/j1/inbox.jsonl', '/jobs/j1/runtime.json', '/jobs/j1/agent-mcp.json', '/jobs/j1/snapshots/1/model.step', '/jobs/j1/agent/../journal.jsonl'])
    assert.equal(refusedInCall('reverse_feature_list', { path: p }, job).length, 1, p)
  assert.equal(refusedInCall('scanruler_batch', { calls: [{ tool: 'view_render', to: '/jobs/j1/journal.jsonl' }] }, job).length, 1, 'a batched answer written into the journal')
  assert.equal(refusedInCall('reverse_feature_list', { path: '/jobs/j10/x' }, job).length, 1, 'a sibling sharing the prefix')
  assert.equal(refusedInCall('reverse_feature_list', { path: 42 }, job).length, 1)
})

test('the contract names what moved: a parameter gone, a blocked tool renamed', async () => {
  const { checkTools, TOOLS_USED, BLOCKED_MUST_EXIST } = await import('../src/upstream-adapter/contract.ts')
  const full = [...new Set([...Object.keys(TOOLS_USED), ...BLOCKED_MUST_EXIST])].map((name) => ({
    name,
    inputSchema: { type: 'object' as const, properties: Object.fromEntries((TOOLS_USED[name] ?? []).map((p) => [p, {}])) },
  }))
  assert.ok(checkTools(full).filter((i) => i.item !== 'agent tool set').every((i) => i.ok))
  const moved = full
    .filter((t) => t.name !== 'session_reset')
    .map((t) => (t.name === 'reverse_body_review' ? { ...t, inputSchema: { type: 'object' as const, properties: { tolerance: {} } } } : t))
  const broken = checkTools(moved).filter((i) => !i.ok && i.item !== 'agent tool set')
  assert.deepEqual(
    broken.map((b) => `${b.item}: ${b.detail}`),
    ['tool reverse_body_review: parameters gone: picture', 'blocked session_reset: renamed or gone: the agent block no longer applies to it'],
  )
})

test('the brief reaches the planner, and nothing is said without one', () => {
  assert.ok(plannerInput({}, {}, [], 'The key slot is broken').includes(briefText('The key slot is broken')))
  assert.ok(!plannerInput({}, {}, []).includes('Brief'))
})

test('majorPlaces drops places too shallow to be a feature', () => {
  const review = { bodies: 1, byFeature: [], features: [], places: [{ kind: 'excess', mm3: 900, maxDepth: 4, maker: null }, { kind: 'off', mm3: 50, maxDepth: 0.15, maker: null }, { kind: 'missing', mm3: 20, maker: null }] }
  assert.deepEqual(majorPlaces(review, 0.1).map((p) => p.mm3), [900, 20])
})

test('a project export replaces the job’s earlier one whole, leaving no partial file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eitri-save-'))
  const path = join(dir, 'part.scanruler')
  writeFileSync(path, 'first run')
  const asked: Record<string, unknown>[] = []
  // As the app does: a project is never written over an existing file.
  const up = {
    call: async (_tool: string, args: Record<string, unknown>) => {
      asked.push(args)
      writeFileSync(String(args.path), 'correction pass', { flag: 'wx' })
      return { file: { path: args.path } }
    },
  } as unknown as Upstream
  assert.equal(await saveProject(up, path), path)
  assert.equal(readFileSync(path, 'utf8'), 'correction pass')
  assert.deepEqual(readdirSync(dir), ['part.scanruler'])
  assert.match(String(asked[0].path), /part\.saving-\d+-\d+\.scanruler$/, 'saved under a fresh name, still a project file')
})
