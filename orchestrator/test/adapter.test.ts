// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentMayCall, agentTools, batchedTools, changesModel, type UpstreamTool } from '../src/upstream-adapter/index.ts'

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

test('batched tool names are read from a list or a JSON string', () => {
  assert.deepEqual(batchedTools({ calls: '[{"tool":"scan_open"}]' }), ['scan_open'])
  assert.deepEqual(batchedTools({ calls: 'not json' }), [])
  assert.deepEqual(batchedTools({}), [])
})
