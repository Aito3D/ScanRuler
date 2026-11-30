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

test('the agent gets only the upstream MCP server and ToolSearch to load its schemas', () => {
  const args = claudeArgs(base)
  const after = (flag: string) => args[args.indexOf(flag) + 1]
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(after('--tools'), 'ToolSearch')
  assert.equal(after('--allowedTools'), 'mcp__eitri ToolSearch')
  assert.equal(after('--setting-sources'), 'local')
  assert.ok(!args.includes('--bare'))
  assert.ok(claudeArgs({ ...base, auth: 'api_key' }).includes('--bare'))
})

test('a session the person may switch is kept on disk, then carried on by id', () => {
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]
  assert.ok(claudeArgs(base).includes('--no-session-persistence'))
  const first = claudeArgs({ ...base, session: { id: 'abc', resume: false } })
  assert.equal(after(first, '--session-id'), 'abc')
  assert.ok(!first.includes('--no-session-persistence'))
  const next = claudeArgs({ ...base, auth: 'api_key', model: 'm2', session: { id: 'abc', resume: true } })
  assert.equal(after(next, '--resume'), 'abc')
  assert.equal(after(next, '--model'), 'm2')
})
