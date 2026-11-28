// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentEnv, claudeArgs, type AgentOptions } from '../src/agent.ts'

const base: AgentOptions = { kind: 'claude', mcpConfigPath: '/x.json', systemPrompt: 's', task: 't', cwd: '/', transcriptPath: '/t', auth: 'subscription', maxTurns: 5, timeoutMs: 1 }

test('subscription mode strips the API key so the local login is used', () => {
  const env = agentEnv('subscription', { ANTHROPIC_API_KEY: 'sk-test', PATH: '/bin' })
  assert.equal(env.ANTHROPIC_API_KEY, undefined)
  assert.equal(env.PATH, '/bin')
})

test('the agent gets only the upstream MCP server and no built-in tools', () => {
  const args = claudeArgs(base)
  const after = (flag: string) => args[args.indexOf(flag) + 1]
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(after('--tools'), '')
  assert.equal(after('--allowedTools'), 'mcp__scanruler')
  assert.equal(after('--setting-sources'), 'local')
  assert.ok(!args.includes('--bare'))
  assert.ok(claudeArgs({ ...base, auth: 'api_key' }).includes('--bare'))
})
