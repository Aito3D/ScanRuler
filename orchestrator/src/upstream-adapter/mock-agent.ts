// SPDX-License-Identifier: AGPL-3.0-only
// A stand-in for the LLM agent, for tests and dry runs: started like `claude -p`
// with the same --mcp-config, it talks to the Eitri proxy and models the scan's
// bounding box as a sketch and an extrude, checkpointing in between. What is
// already built (a recovered job) is not built again.
// EITRI_MOCK_STALL=1: hang after the checkpoint, for the kill-and-recover test.
// EITRI_MOCK_DELAY_MS: pause after each call, so a test can watch a job that is still running.
// EITRI_MOCK_HOLE=<diameter>: also cut a round hole through the middle.
// EITRI_MOCK_HEIGHT_OFF=<mm>: extrude the block that much taller than the scan (a numeric error to correct).
// EITRI_MOCK_LABEL_WRONG=1: hand over a wrongly named feature first (finish_job sends it back).
// EITRI_MOCK_AWAIT_NOTES=1: after building, keep checkpointing until notes come,
//   then apply each the way the real agent should: a correction naming a
//   diameter edits the existing hole sketch, anything else is declined.
// Usage: node mock-agent.ts <mcp-config.json>
import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const server = Object.values(config.mcpServers)[0] as { url: string; headers: Record<string, string> }
const client = new Client({ name: 'eitri-mock-agent', version: '0.1.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }))
let turns = 0
type Note = { noteId: string; priority: string; text: string }
const inbox: Note[] = []
const call = async (name: string, args: Record<string, unknown> = {}) => {
  turns++
  const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 24 * 3600_000 })) as { isError?: boolean; content?: { text?: string }[] }
  const text = r.content?.[0]?.text ?? ''
  for (const c of r.content ?? []) if (c.text?.startsWith('pilotNotes')) inbox.push(...(JSON.parse(c.text.slice(c.text.indexOf('\n') + 1)) as Note[]))
  if (r.isError) throw new Error(`${name}: ${text}`)
  await new Promise((done) => setTimeout(done, Number(process.env.EITRI_MOCK_DELAY_MS ?? 0)))
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
const say = (text: string) => console.log(JSON.stringify({ type: 'assistant', message: { id: `m${turns}`, content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 }, model: 'mock' } }))

let result = ''
let isError = false
try {
  const { scan } = await call('session_state')
  const { min, max } = scan.bounds as { min: number[]; max: number[] }
  const names = new Set<string>(((await call('reverse_feature_list', { detail: 'brief' })).features ?? []).map((f: { name: string }) => f.name))
  if (!names.has('Outline')) {
    say('Sketching the outline from the bounding box.')
    await call('report_progress', { message: 'Outline sketch from the bounding box', stage: 'build' })
    await call('reverse_feature_add', {
      feature: { kind: 'sketch', name: 'Outline', plane: { kind: 'world', axis: 'z' }, sketch: { shapes: [{ kind: 'rectangle', id: 1, from: [min[0], min[1]], to: [max[0], max[1]] }] } },
      detail: 'none',
    })
    await call('checkpoint', { label: 'outline' })
    if (process.env.EITRI_MOCK_STALL === '1') await new Promise(() => {})
  }
  if (!names.has('Block')) {
    await call('log_open_question', { question: 'Are the edges sharp?', assumption: 'Sharp: the mock models no rounds.' })
    await call('reverse_feature_add', {
      feature: { kind: 'extrude', name: 'Block', sketchId: 'Outline', regions: 'all', extent: { kind: 'distance', from: min[2], to: max[2] + Number(process.env.EITRI_MOCK_HEIGHT_OFF ?? 0) }, op: 'new' },
      detail: 'none',
    })
    await call('checkpoint', { label: 'block' })
  }
  const hole = Number(process.env.EITRI_MOCK_HOLE ?? 0)
  const centre = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
  const holeSketch = (d: number) => ({ entities: [{ id: 1, kind: 'circle', c: centre, r: d / 2 }] })
  if (hole && !names.has('Hole')) {
    await call('reverse_feature_add', {
      features: [
        { kind: 'sketch', name: 'Hole sketch', plane: { kind: 'world', axis: 'z' }, sketch: holeSketch(hole) },
        { kind: 'extrude', name: 'Hole', sketchId: 'Hole sketch', regions: 'all', extent: { kind: 'distance', from: min[2] - 1, to: max[2] + 1 }, op: 'cut' },
      ],
      detail: 'none',
    })
  }
  if (process.env.EITRI_MOCK_AWAIT_NOTES === '1') for (let i = 0; i < 200 && !inbox.length; i++) await call('checkpoint', { label: 'still working' })
  {
    // Notes left before the run (on a queued job, or on the last result) came with the first call.
    for (const n of inbox.splice(0)) {
      const d = /Ø\s*(\d+(?:[.,]\d+)?)/.exec(n.text)?.[1]
      if (n.priority === 'correction' && d && hole) {
        await call('reverse_feature_update', { feature: 'Hole sketch', set: { sketch: holeSketch(Number(d.replace(',', '.'))) }, detail: 'none' })
        await call('resolve_note', { noteId: n.noteId, outcome: 'applied', reply: `Hole sketch set to Ø${d}.` })
      } else {
        await call('resolve_note', { noteId: n.noteId, outcome: 'declined', reply: 'The mock agent applies hole diameters only.' })
      }
    }
  }
  result = `Mock agent: block ${max.map((v, k) => (v - min[k]).toFixed(2)).join(' × ')} mm from the bounding box.`
  const built = ((await call('reverse_feature_list', { detail: 'brief' })).features ?? []).map((f: { name: string }) => f.name)
  // EITRI_MOCK_LABEL_WRONG=1: first hand over a label that names no feature, as a model might.
  if (process.env.EITRI_MOCK_LABEL_WRONG === '1') await call('finish_job', { summary: result, features: [{ name: 'Plate (sketch + extrude)', support: 'measured' }], roundings: [] }).catch(() => {})
  const handOver = () => call('finish_job', { summary: result, features: built.map((name: string) => ({ name, support: 'measured', basis: 'bounding box' })), roundings: [] })
  // A place still off is sent back once; the mock has no feature to add and hands over again, as the agent may.
  await handOver().catch((e) => (/still off by more than/.test(String(e)) ? handOver() : Promise.reject(e)))
} catch (e) {
  isError = true
  result = e instanceof Error ? e.message : String(e)
}
await client.close()
// The same final line claude -p --output-format stream-json ends with.
console.log(JSON.stringify({ type: 'result', is_error: isError, result, num_turns: turns, usage: { input_tokens: 0, output_tokens: 0 }, model: 'mock' }))
process.exit(isError ? 1 : 0)
