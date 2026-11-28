// SPDX-License-Identifier: AGPL-3.0-only
// A stand-in for the LLM agent, for tests and dry runs: started like `claude -p`
// with the same --mcp-config, it reaches the tab through its own relaying copy
// of the MCP server and models the scan's bounding box as one block.
// Usage: node mock-agent.ts <mcp-config.json>
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { AGENT_SERVER_NAME } from './index.ts'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const server = config.mcpServers[AGENT_SERVER_NAME]
const client = new Client({ name: 'eitri-mock-agent', version: '0.1.0' })
await client.connect(
  new StdioClientTransport({ command: server.command, args: server.args, env: { ...(process.env as Record<string, string>), ...server.env }, stderr: 'ignore' }),
)
let turns = 0
const call = async (name: string, args: Record<string, unknown> = {}) => {
  turns++
  const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 })) as { isError?: boolean; content?: { text?: string }[] }
  const text = r.content?.[0]?.text ?? ''
  if (r.isError) throw new Error(`${name}: ${text}`)
  return JSON.parse(text)
}

let result = ''
let isError = false
try {
  const { scan } = await call('session_state')
  const { min, max } = scan.bounds as { min: number[]; max: number[] }
  await call('reverse_feature_add', {
    feature: { kind: 'sketch', name: 'Outline', plane: { kind: 'world', axis: 'z' }, sketch: { shapes: [{ kind: 'rectangle', id: 1, from: [min[0], min[1]], to: [max[0], max[1]] }] } },
    detail: 'none',
  })
  await call('reverse_feature_add', {
    feature: { kind: 'extrude', name: 'Block', sketchId: 'Outline', regions: 'all', extent: { kind: 'distance', from: min[2], to: max[2] }, op: 'new' },
    detail: 'none',
  })
  result = `Mock agent: block ${max.map((v, k) => (v - min[k]).toFixed(2)).join(' × ')} mm from the bounding box.`
} catch (e) {
  isError = true
  result = e instanceof Error ? e.message : String(e)
}
await client.close()
// The same final line claude -p --output-format stream-json ends with.
console.log(JSON.stringify({ type: 'result', is_error: isError, result, num_turns: turns, usage: { input_tokens: 0, output_tokens: 0 }, model: 'mock' }))
process.exit(isError ? 1 : 0)
